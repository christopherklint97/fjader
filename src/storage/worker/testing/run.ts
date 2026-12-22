// Drives createWorker in-process for unit tests: requests as promises, events in a list.
import type { NodeRow, ProjectId, ProjectMeta } from '../../../model/types'
import type { StorageError, StorageEvent, StoredDoc } from '../../protocol'
import type { WorkerOptions } from '../context'
import type { Db } from '../db'
import { type Faults, noFaults, withFaults } from '../faults'
import { createWorker, type StorageWorker } from '../index'
import type { NodeEnv } from './node-env'

/** Short timers, so that tests run fast. */
export const FAST: Partial<WorkerOptions> = { batchMs: 5, retryMs: 5 }

export interface TestWorker {
	worker: StorageWorker
	events: StorageEvent[]
	faults: Faults
	call<T = unknown>(method: string, ...args: unknown[]): Promise<T>
	open(p: Record<string, unknown> & { projectId: ProjectId }): Promise<ProjectMeta>
	append(sceneId: string, seq: number, bytes: Uint8Array): void
	/** appendUpdates: several updates in one message. */
	appendMany(updates: { sceneId: string; seq: number; bytes: Uint8Array }[]): void
	closeDoc(sceneId: string): void
	db(): Db
	/** Resolves once pred holds for some event, or rejects after ms. */
	until(pred: (e: StorageEvent) => boolean, ms?: number): Promise<StorageEvent>
	/** Resolves after every database operation queued so far has run. */
	idle(): Promise<void>
}

export function startWorker(env: NodeEnv, options: Partial<WorkerOptions> = FAST): TestWorker {
	const events: StorageEvent[] = []
	const waiters: { pred: (e: StorageEvent) => boolean; resolve: (e: StorageEvent) => void }[] = []
	const pending = new Map<number, { resolve(v: unknown): void; reject(e: StorageError): void }>()
	const faults = noFaults()
	const wrap = env.wrap
	env.wrap = (db) => withFaults(wrap ? wrap(db) : db, faults)
	let nextId = 1
	const worker = createWorker(
		env,
		(message) => {
			if (message.kind === 'event') {
				events.push(message.event)
				for (const w of [...waiters]) {
					if (w.pred(message.event)) {
						waiters.splice(waiters.indexOf(w), 1)
						w.resolve(message.event)
					}
				}
				return
			}
			const p = pending.get(message.id)
			pending.delete(message.id)
			if (message.ok) p?.resolve(message.value)
			else p?.reject(message.error)
		},
		options,
	)
	const call = <T>(method: string, ...args: unknown[]) =>
		new Promise<T>((resolve, reject) => {
			const id = nextId++
			pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
			worker.receive({ kind: 'request', id, method, args })
		})
	const t: TestWorker = {
		worker,
		events,
		faults,
		call,
		open: (p) => call<ProjectMeta>('open', p),
		append(sceneId, seq, bytes) {
			worker.receive({ kind: 'notify', method: 'appendUpdate', args: [sceneId, seq, bytes] })
		},
		appendMany(updates) {
			worker.receive({ kind: 'notify', method: 'appendUpdates', args: [updates] })
		},
		closeDoc(sceneId) {
			worker.receive({ kind: 'notify', method: 'closeDoc', args: [sceneId] })
		},
		db() {
			const session = worker.session()
			if (!session) throw new Error('no project is open')
			return session.db
		},
		until(pred, ms = 2000) {
			const seen = events.find(pred)
			if (seen) return Promise.resolve(seen)
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('timed out waiting for an event')), ms)
				waiters.push({
					pred,
					resolve: (e) => {
						clearTimeout(timer)
						resolve(e)
					},
				})
			})
		},
		async idle() {
			await call('getMeta').catch(() => {})
		},
	}
	return t
}

/** Creates a project and returns its one scene, opened. */
export async function createProject(
	t: TestWorker,
	projectId: ProjectId = 'p1',
): Promise<{ meta: ProjectMeta; scene: NodeRow; doc: StoredDoc }> {
	const meta = await t.open({ projectId, create: { title: 'Test', lang: 'en' } })
	const tree = await t.call<NodeRow[]>('loadTree')
	const scene = tree.find((n) => n.kind === 'scene')
	if (!scene) throw new Error('a new project has no scene')
	const [doc] = await t.call<StoredDoc[]>('openDocs', [scene.id])
	if (!doc) throw new Error('no document')
	return { meta, scene, doc }
}

/** A NodeRow with defaults. */
export function node(row: Partial<NodeRow> & Pick<NodeRow, 'id' | 'kind' | 'ord'>): NodeRow {
	return {
		parentId: null,
		title: '',
		synopsis: '',
		status: 'none' as NodeRow['status'],
		labels: [],
		words: 0,
		chars: 0,
		blocks: 0,
		createdAt: 1,
		updatedAt: 1,
		trashedAt: null,
		...row,
	}
}

export function durableSeq(events: StorageEvent[], sceneId: string): number {
	let seq = 0
	for (const e of events)
		if (e.type === 'durable' && e.sceneId === sceneId) seq = Math.max(seq, e.seq)
	return seq
}
