// The storage worker's message loop (architecture.md section 6.3): one promise chain so that no
// two database operations interleave, and the handler table. entry.ts connects it to the worker
// scope; unit tests connect it to a test environment.
import type { FromWorker, ToWorker } from '../messages'
import type { StorageEvent, UpdateToStore } from '../protocol'
import { type Ctx, DEFAULT_OPTIONS, WithTransfer, type WorkerOptions } from './context'
import type { WorkerEnv } from './env'
import { failure, toStorageError } from './errors'
import { backupHandlers, checkProjectFile, readProjectFile } from './handlers/backup'
import { bookmarkHandlers } from './handlers/bookmarks'
import { appendUpdate, closeDoc, docHandlers } from './handlers/docs'
import { openProject } from './handlers/lifecycle'
import { metaHandlers } from './handlers/meta'
import { searchHandlers } from './handlers/search'
import { snapshotHandlers } from './handlers/snapshots'
import { treeHandlers } from './handlers/tree'
import { wordHandlers } from './handlers/words'
import type { Session } from './session'

// biome-ignore lint/suspicious/noExplicitAny: each handler declares its own arguments
type Handler = (ctx: Ctx, ...args: any[]) => Promise<unknown>

/** Every request but open and close, by method name. */
export const HANDLERS: Record<string, Handler> = {
	flush: (ctx) => (ctx as Session).flush(),
	...treeHandlers,
	...docHandlers,
	...metaHandlers,
	...searchHandlers,
	...snapshotHandlers,
	...bookmarkHandlers,
	...wordHandlers,
	...backupHandlers,
}

export type Post = (message: FromWorker, transfer: Transferable[]) => void

/** Answers test hooks (the harness build only). */
export type DebugHook = (session: Session | null, op: string, args: unknown[]) => Promise<unknown>

export interface StorageWorker {
	receive(message: ToWorker): void
	/** The open project, for tests. */
	session(): Session | null
}

export function createWorker(
	env: WorkerEnv,
	post: Post,
	options: Partial<WorkerOptions> = {},
	debug?: DebugHook,
): StorageWorker {
	const opts: WorkerOptions = { ...DEFAULT_OPTIONS, ...options }
	let session: Session | null = null
	let started = false

	let chain: Promise<unknown> = Promise.resolve()
	const serial = <T>(fn: () => Promise<T>): Promise<T> => {
		const run = chain.then(fn, fn)
		chain = run.catch(() => {})
		return run
	}
	const emit = (event: StorageEvent) => post({ kind: 'event', event }, [])

	async function handle(method: string, args: unknown[]): Promise<unknown> {
		if (method === 'open') {
			// One worker opens one project, once; the client starts a new worker for the next.
			if (started) throw failure('invalid', 'this worker has already opened a project')
			started = true
			const opened = await openProject({ env, options: opts, emit, serial }, args[0] as never)
			session = opened.session
			return opened.meta
		}
		if (method === 'projectFile' || method === 'checkProject') {
			// The raw file of a project, opened or not, or a check of it (docs/specs/13-backup.md).
			// With the project open here its lock is already held; otherwise the worker takes it
			// for the read.
			const projectId = args[0]
			if (typeof projectId !== 'string' || !/^[\w-]+$/.test(projectId)) {
				throw failure('invalid', 'the project id must be letters, digits, - and _')
			}
			const read = () =>
				method === 'projectFile'
					? readProjectFile(env, projectId)
					: checkProjectFile(env, projectId)
			if (session?.projectId === projectId) return read()
			if (session) throw failure('invalid', 'another project is open')
			started = true
			const release = await env.lock(projectId, () => emit({ type: 'lock-waiting' }))
			try {
				return await read()
			} finally {
				await env.release(projectId).catch(() => {})
				release()
			}
		}
		const current = session
		if (!current) throw failure('invalid', 'no project is open')
		if (method === 'close') {
			session = null
			return current.close()
		}
		const handler = Object.hasOwn(HANDLERS, method) ? HANDLERS[method] : undefined
		if (!handler) throw failure('invalid', `unknown request ${method}`)
		return handler(current, ...args)
	}

	function respond(id: number, result: Promise<unknown>) {
		result.then(
			(value) => {
				if (value instanceof WithTransfer) {
					post({ kind: 'response', id, ok: true, value: value.value }, value.transfer)
				} else {
					post({ kind: 'response', id, ok: true, value }, [])
				}
			},
			(error) => post({ kind: 'response', id, ok: false, error: toStorageError(error) }, []),
		)
	}

	return {
		session: () => session,
		receive(message) {
			switch (message.kind) {
				case 'request':
					respond(
						message.id,
						serial(() => handle(message.method, message.args)),
					)
					break
				case 'notify': {
					const [sceneId, seq, bytes] = message.args as [string, number, Uint8Array]
					// Through the chain like requests, so that an update is queued after every request
					// sent before it: a createNodes ahead of it has made its scene by then.
					serial(async () => {
						const current = session
						if (!current) return
						if (message.method === 'appendUpdate') appendUpdate(current, sceneId, seq, bytes)
						else if (message.method === 'appendUpdates') {
							// All in one step: no commit can come between them, so the next commit's
							// transaction holds all of them.
							for (const update of message.args[0] as UpdateToStore[]) {
								appendUpdate(current, update.sceneId, update.seq, update.bytes)
							}
						} else await closeDoc(current, sceneId)
					}).catch(() => {})
					break
				}
				case 'debug':
					if (!debug) {
						respond(message.id, Promise.reject(failure('invalid', 'no test hooks in this build')))
					} else {
						respond(
							message.id,
							serial(() => debug(session, message.op, message.args)),
						)
					}
					break
			}
		},
	}
}
