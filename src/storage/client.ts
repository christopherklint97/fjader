// The main-thread side of the storage protocol (architecture.md section 6.3). It starts the
// worker, matches responses to requests, rejects failed requests with a StorageRequestError,
// transfers large byte buffers, delivers events, and owns recovery (section 6.4, step 8): the
// restart after three failed attempts or when the worker dies, and the `restarted` and
// `stopped` events.
import type { ClipboardPiece } from '../model/clipboard'
import type { ProjectId, ProjectMeta } from '../model/types'
import type { FromWorker, ToWorker } from './messages'
import type {
	StorageClient,
	StorageError,
	StorageErrorCode,
	StorageEvent,
	StoredDoc,
} from './protocol'

/** A rejected storage request: an Error that is also a StorageError. */
export class StorageRequestError extends Error implements StorageError {
	readonly code: StorageErrorCode
	constructor(error: StorageError) {
		super(error.message)
		this.name = 'StorageRequestError'
		this.code = error.code
	}
}

/** What the client needs of a Worker; tests pass their own. */
export interface WorkerLike {
	postMessage(message: ToWorker, transfer: Transferable[]): void
	terminate(): void
	addEventListener(type: 'message' | 'error' | 'messageerror', listener: (e: Event) => void): void
	removeEventListener(
		type: 'message' | 'error' | 'messageerror',
		listener: (e: Event) => void,
	): void
}

export interface ClientOptions {
	/** Starts a storage worker. Default: the module worker of ./worker/entry.ts. */
	createWorker?: () => WorkerLike
	/** Whether OPFS exists on this page. Default: navigator.storage.getDirectory is a function. */
	available?: () => boolean
	/** A request that has had no answer, and a worker that has sent nothing, for this long means
	 * the worker hangs: it is restarted like one that died. Default 60 s. */
	requestTimeoutMs?: number
}

/** After this many failed attempts in a row the client restarts the worker (section 6.4). */
const FAILED_ATTEMPTS = 3
/** At most this many automatic restarts within RESTART_WINDOW_MS; one more stops storage. */
const MAX_RESTARTS = 3
const RESTART_WINDOW_MS = 10 * 60 * 1000
const REQUEST_TIMEOUT_MS = 60_000

/** The main-thread lock a client holds while it has a project open, across restarts of its
 * worker. Another tab takes it before starting a worker, so that it never takes the project's
 * lock in the moment a restart hands it from the old worker to the new one. */
export function clientLockName(projectId: ProjectId): string {
	return `fjader:client:${projectId}`
}

function lockManager(): LockManager | undefined {
	return typeof navigator === 'undefined' ? undefined : navigator.locks
}

/** Starts the storage worker as a module worker. */
export function startStorageWorker(): WorkerLike {
	return new Worker(new URL('./worker/entry.ts', import.meta.url), {
		type: 'module',
		name: 'fjader-storage',
	}) as unknown as WorkerLike
}

function defaultAvailable(): boolean {
	return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function'
}

function storageError(code: StorageErrorCode, message: string): StorageRequestError {
	return new StorageRequestError({ code, message })
}

/** A buffer that can be transferred without detaching memory other than bytes' own. */
function transferable(bytes: unknown): Transferable[] {
	if (!(bytes instanceof Uint8Array)) return []
	const buffer = bytes.buffer
	if (!(buffer instanceof ArrayBuffer)) return []
	return bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength ? [buffer] : []
}

interface Pending {
	resolve(value: unknown): void
	reject(error: StorageRequestError): void
	sentAt: number
}

class Client implements StorageClient {
	private worker: WorkerLike | null = null
	private detach: (() => void) | null = null
	private nextId = 1
	private pending = new Map<number, Pending>()
	private listeners = new Set<(e: StorageEvent) => void>()
	/** The open project, once open has resolved. */
	private projectId: ProjectId | null = null
	private restarting: Promise<void> | null = null
	private stoppedWith: StorageRequestError | null = null
	/** The current worker was started by a restart and has not stored anything yet. */
	private unproven = false
	private restarts: number[] = []
	private opening = false
	private releaseClientLock: (() => void) | null = null
	/** When the current worker last sent anything. */
	private lastHeard = 0
	private watchdog: ReturnType<typeof setTimeout> | null = null

	constructor(
		private readonly spawnWorker: () => WorkerLike,
		private readonly available: () => boolean,
		private readonly requestTimeoutMs: number,
	) {}

	// ---------------------------------------------------------------- worker

	private spawn(): WorkerLike {
		const worker = this.spawnWorker()
		const onMessage = (e: Event) => this.onMessage(worker, (e as MessageEvent<FromWorker>).data)
		const onDeath = () => this.onDeath(worker)
		worker.addEventListener('message', onMessage)
		worker.addEventListener('error', onDeath)
		worker.addEventListener('messageerror', onDeath)
		this.detach = () => {
			worker.removeEventListener('message', onMessage)
			worker.removeEventListener('error', onDeath)
			worker.removeEventListener('messageerror', onDeath)
		}
		this.worker = worker
		this.lastHeard = Date.now()
		return worker
	}

	/** Takes the client lock of the project, reporting lock-waiting while another tab has it. */
	/** Takes the project's client lock. With `wait` false, a lock held elsewhere rejects with
	 * `io` instead of waiting for it. */
	private async takeClientLock(projectId: ProjectId, wait = true): Promise<void> {
		const locks = lockManager()
		if (!locks) return
		let release = () => {}
		const held = new Promise<void>((resolve) => {
			release = resolve
		})
		await new Promise<void>((granted, failed) => {
			const hold = () => {
				granted()
				return held
			}
			locks
				.request(clientLockName(projectId), { ifAvailable: true }, (lock) => {
					if (lock) return hold()
					if (!wait) {
						failed(storageError('io', 'the project is open in another tab or window'))
						return null
					}
					this.emit({ type: 'lock-waiting' })
					locks.request(clientLockName(projectId), hold).catch(failed)
					return null
				})
				.catch(failed)
		})
		this.releaseClientLock = release
	}

	private letGoOfClientLock(): void {
		this.releaseClientLock?.()
		this.releaseClientLock = null
	}

	/** Restarts a worker that has answered nothing for requestTimeoutMs while a request waits. */
	private watch(): void {
		if (this.watchdog !== null) return
		this.watchdog = setTimeout(() => {
			this.watchdog = null
			if (this.pending.size === 0 || !this.worker) return
			const oldest = Math.min(...[...this.pending.values()].map((p) => p.sentAt))
			if (Date.now() - Math.max(oldest, this.lastHeard) < this.requestTimeoutMs) {
				this.watch()
				return
			}
			const error = storageError('io', 'the storage worker stopped answering')
			if (this.projectId === null || this.restarting) this.dispose(error)
			else this.recover(error, false)
		}, this.requestTimeoutMs / 4)
	}

	/** Terminates the worker and rejects every pending request. */
	private dispose(error: StorageRequestError): void {
		this.detach?.()
		this.detach = null
		this.worker?.terminate()
		this.worker = null
		if (this.watchdog !== null) clearTimeout(this.watchdog)
		this.watchdog = null
		const pending = [...this.pending.values()]
		this.pending.clear()
		for (const p of pending) p.reject(error)
	}

	private post<T>(
		worker: WorkerLike,
		method: string,
		args: unknown[],
		transfer: Transferable[] = [],
	) {
		const id = this.nextId++
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, sentAt: Date.now() })
			this.watch()
			try {
				worker.postMessage({ kind: 'request', id, method, args }, transfer)
			} catch (error) {
				this.pending.delete(id)
				reject(storageError('invalid', `cannot send ${method}: ${String(error)}`))
			}
		})
	}

	private async request<T>(
		method: string,
		args: unknown[] = [],
		transfer?: Transferable[],
	): Promise<T> {
		if (this.restarting) await this.restarting.catch(() => {})
		if (this.stoppedWith) throw this.stoppedWith
		const worker = this.worker
		if (!worker || this.projectId === null) throw storageError('invalid', 'no project is open')
		return this.post<T>(worker, method, args, transfer)
	}

	private notify(method: 'appendUpdate' | 'appendUpdates' | 'closeDoc', args: unknown[]): void {
		// While restarting or stopped, nothing is sent: the SceneStore holds every update that is
		// not durable and re-sends it on `restarted`.
		if (!this.worker || this.projectId === null || this.restarting || this.stoppedWith) return
		this.worker.postMessage({ kind: 'notify', method, args }, [])
	}

	private emit(event: StorageEvent): void {
		for (const listener of [...this.listeners]) {
			try {
				listener(event)
			} catch {
				// A listener's failure is its own.
			}
		}
	}

	private onMessage(worker: WorkerLike, message: FromWorker): void {
		if (worker !== this.worker) return
		this.lastHeard = Date.now()
		if (message.kind === 'response') {
			const pending = this.pending.get(message.id)
			if (!pending) return
			this.pending.delete(message.id)
			if (message.ok) pending.resolve(message.value)
			else pending.reject(new StorageRequestError(message.error))
			return
		}
		const event = message.event
		if (event.type === 'durable') this.unproven = false
		this.emit(event)
		if (
			event.type === 'write-error' &&
			event.error.code !== 'invalid' &&
			event.attempts >= FAILED_ATTEMPTS
		) {
			this.recover(new StorageRequestError(event.error), true)
		}
	}

	private onDeath(worker: WorkerLike): void {
		if (worker !== this.worker) return
		if (this.projectId === null || this.restarting) {
			// Died while opening, or while a restart opens it: the worker could not start. The
			// rejected open stops storage when a restart is opening it.
			this.dispose(storageError('unavailable', 'the storage worker failed to start'))
			return
		}
		this.recover(storageError('io', 'the storage worker stopped'), false)
	}

	/** Restarts the worker. Storage stops instead when a worker started by a restart reaches
	 * three failed attempts before storing anything (section 6.4, step 8), or when restarts have
	 * become too frequent. */
	private recover(error: StorageRequestError, attemptsFailed: boolean): void {
		if (this.restarting || this.stoppedWith || this.projectId === null) return
		const now = Date.now()
		this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS)
		if ((attemptsFailed && this.unproven) || this.restarts.length >= MAX_RESTARTS) {
			this.stop(error)
			return
		}
		this.restart().catch(() => {
			// restart() has emitted `stopped`.
		})
	}

	private stop(error: StorageRequestError): void {
		if (this.stoppedWith) return
		this.stoppedWith = error
		this.dispose(storageError('io', error.message))
		this.emit({ type: 'stopped', error: { code: error.code, message: error.message } })
	}

	// ---------------------------------------------------------------- lifecycle

	on(listener: (e: StorageEvent) => void): () => void {
		this.listeners.add(listener)
		return () => this.listeners.delete(listener)
	}

	/** `importFrom` is transferred to the worker when it fills its own buffer: the caller's
	 * buffer is detached afterwards. Pass a copy to keep it. */
	async open(p: Parameters<StorageClient['open']>[0]): Promise<ProjectMeta> {
		if (this.opening || this.worker || this.projectId !== null) {
			throw storageError('invalid', 'a project is already open; close it first')
		}
		if (!this.available()) throw storageError('unavailable', 'this browser offers no OPFS')
		this.opening = true
		try {
			await this.takeClientLock(p.projectId)
			let worker: WorkerLike
			try {
				worker = this.spawn()
			} catch (error) {
				throw storageError('unavailable', `the storage worker failed to start: ${String(error)}`)
			}
			this.stoppedWith = null
			this.unproven = false
			this.restarts = []
			try {
				const meta = await this.post<ProjectMeta>(worker, 'open', [p], transferable(p.importFrom))
				this.projectId = p.projectId
				return meta
			} catch (error) {
				if (this.worker === worker) this.dispose(storageError('io', 'open failed'))
				throw error
			}
		} catch (error) {
			this.letGoOfClientLock()
			throw error
		} finally {
			this.opening = false
		}
	}

	async restart(): Promise<void> {
		if (this.restarting) return this.restarting
		const projectId = this.projectId
		if (projectId === null) throw storageError('invalid', 'no project is open')
		if (this.stoppedWith) throw this.stoppedWith
		this.restarts.push(Date.now())
		const run = async () => {
			this.dispose(storageError('io', 'the storage worker was restarted'))
			// Terminating the old worker releases its lock; wait for that, so that the new worker
			// takes the lock without reporting lock-waiting. Another tab waits for the client
			// lock, which this client keeps, so the project's lock cannot go to that tab.
			await lockManager()
				?.request(`fjader:project:${projectId}`, async () => {})
				.catch(() => {})
			const worker = this.spawn()
			this.unproven = true
			let meta: ProjectMeta
			try {
				meta = await this.post<ProjectMeta>(worker, 'open', [{ projectId }])
			} catch (error) {
				this.restarting = null
				const failed =
					error instanceof StorageRequestError ? error : storageError('io', String(error))
				this.stop(failed)
				throw failed
			}
			this.restarting = null
			this.emit({ type: 'restarted', meta })
		}
		this.restarting = run()
		return this.restarting
	}

	flush(): Promise<void> {
		return this.request('flush')
	}

	async close(): Promise<void> {
		if (this.restarting) await this.restarting.catch(() => {})
		const worker = this.worker
		const open = this.projectId !== null && !this.stoppedWith
		this.projectId = null
		try {
			if (worker && open) await this.post(worker, 'close', [])
		} finally {
			if (this.worker === worker) this.dispose(storageError('io', 'the project was closed'))
			this.stoppedWith = null
			this.letGoOfClientLock()
		}
	}

	// ---------------------------------------------------------------- tree

	loadTree() {
		return this.request<Awaited<ReturnType<StorageClient['loadTree']>>>('loadTree')
	}
	createNodes(...args: Parameters<StorageClient['createNodes']>) {
		return this.request<void>('createNodes', args)
	}
	updateNode(...args: Parameters<StorageClient['updateNode']>) {
		return this.request<void>('updateNode', args)
	}
	moveNode(...args: Parameters<StorageClient['moveNode']>) {
		return this.request<void>('moveNode', args)
	}
	trashNode(...args: Parameters<StorageClient['trashNode']>) {
		return this.request<void>('trashNode', args)
	}
	restoreNode(...args: Parameters<StorageClient['restoreNode']>) {
		return this.request<void>('restoreNode', args)
	}
	purgeNodes(...args: Parameters<StorageClient['purgeNodes']>) {
		return this.request<void>('purgeNodes', args)
	}

	// ---------------------------------------------------------------- documents

	openDocs(sceneIds: Parameters<StorageClient['openDocs']>[0]) {
		return this.request<StoredDoc[]>('openDocs', [sceneIds])
	}
	/** The bytes are copied, not transferred: the caller keeps them until they are durable. */
	appendUpdate(...args: Parameters<StorageClient['appendUpdate']>): void {
		this.notify('appendUpdate', args)
	}
	/** In one message, so that the worker queues them in one step and commits them together. */
	appendUpdates(...args: Parameters<StorageClient['appendUpdates']>): void {
		this.notify('appendUpdates', args)
	}
	closeDoc(...args: Parameters<StorageClient['closeDoc']>): void {
		this.notify('closeDoc', args)
	}
	clipboardContent(parts: Parameters<StorageClient['clipboardContent']>[0]) {
		return this.request<ClipboardPiece[]>('clipboardContent', [parts])
	}

	// ---------------------------------------------------------------- later packages

	search(...args: Parameters<StorageClient['search']>) {
		return this.request<Awaited<ReturnType<StorageClient['search']>>>('search', args)
	}
	searchScene(...args: Parameters<StorageClient['searchScene']>) {
		return this.request<Awaited<ReturnType<StorageClient['searchScene']>>>('searchScene', args)
	}
	allText() {
		return this.request<Awaited<ReturnType<StorageClient['allText']>>>('allText')
	}
	createSnapshot(...args: Parameters<StorageClient['createSnapshot']>) {
		return this.request<Awaited<ReturnType<StorageClient['createSnapshot']>>>(
			'createSnapshot',
			args,
		)
	}
	listSnapshots(...args: Parameters<StorageClient['listSnapshots']>) {
		return this.request<Awaited<ReturnType<StorageClient['listSnapshots']>>>('listSnapshots', args)
	}
	getSnapshot(...args: Parameters<StorageClient['getSnapshot']>) {
		return this.request<Awaited<ReturnType<StorageClient['getSnapshot']>>>('getSnapshot', args)
	}
	renameSnapshot(...args: Parameters<StorageClient['renameSnapshot']>) {
		return this.request<void>('renameSnapshot', args)
	}
	deleteSnapshot(...args: Parameters<StorageClient['deleteSnapshot']>) {
		return this.request<void>('deleteSnapshot', args)
	}
	listBookmarks() {
		return this.request<Awaited<ReturnType<StorageClient['listBookmarks']>>>('listBookmarks')
	}
	putBookmark(...args: Parameters<StorageClient['putBookmark']>) {
		return this.request<void>('putBookmark', args)
	}
	deleteBookmark(...args: Parameters<StorageClient['deleteBookmark']>) {
		return this.request<void>('deleteBookmark', args)
	}
	getMeta() {
		return this.request<ProjectMeta>('getMeta')
	}
	setMeta(...args: Parameters<StorageClient['setMeta']>) {
		return this.request<void>('setMeta', args)
	}
	wordsToday() {
		return this.request<Awaited<ReturnType<StorageClient['wordsToday']>>>('wordsToday')
	}
	exportBackup() {
		return this.request<Awaited<ReturnType<StorageClient['exportBackup']>>>('exportBackup')
	}
	markBackedUp(...args: Parameters<StorageClient['markBackedUp']>) {
		return this.request<void>('markBackedUp', args)
	}
	stats() {
		return this.request<Awaited<ReturnType<StorageClient['stats']>>>('stats')
	}
	check() {
		return this.request<Awaited<ReturnType<StorageClient['check']>>>('check')
	}

	projectFile(projectId: ProjectId): Promise<Uint8Array> {
		if (this.projectId === projectId) return this.request<Uint8Array>('projectFile', [projectId])
		return this.withoutOpening<Uint8Array>('projectFile', projectId)
	}

	checkProject(projectId: ProjectId): Promise<{ ok: boolean; detail: string }> {
		if (this.projectId === projectId) return this.check()
		return this.withoutOpening('checkProject', projectId)
	}

	/** A request on a project that is not open here, through a worker started for it alone, which
	 * takes the project's locks like an open would and ends afterwards. Rejects with `io` at once
	 * when another tab or window has the project. */
	private async withoutOpening<T>(method: string, projectId: ProjectId): Promise<T> {
		if (this.opening || this.worker || this.projectId !== null) {
			throw storageError('invalid', 'another project is open; close it first')
		}
		if (!this.available()) throw storageError('unavailable', 'this browser offers no OPFS')
		this.opening = true
		try {
			await this.takeClientLock(projectId, false)
			let worker: WorkerLike
			try {
				worker = this.spawn()
			} catch (error) {
				throw storageError('unavailable', `the storage worker failed to start: ${String(error)}`)
			}
			try {
				return await this.post<T>(worker, method, [projectId])
			} finally {
				if (this.worker === worker) this.dispose(storageError('io', 'the read is over'))
			}
		} finally {
			this.letGoOfClientLock()
			this.opening = false
		}
	}
}

export function createStorageClient(options: ClientOptions = {}): StorageClient {
	return new Client(
		options.createWorker ?? startStorageWorker,
		options.available ?? defaultAvailable,
		options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
	)
}
