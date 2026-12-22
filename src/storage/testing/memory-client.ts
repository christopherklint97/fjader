// A StorageClient over in-memory maps, for unit tests (docs/specs/04-project-state.md). It follows
// the protocol of architecture.md section 6: updates are queued and committed in batches with the
// checks of section 6.4 step 3, `durable` and `discarded` events follow a commit, closing a scene
// or flushing folds its log into its state and emits `scene-stats`. Tests can hold commits back,
// make the next call of any method reject, emit any event, and restart the "worker".
//
// It is not imported by app code; every package's unit tests may use it.
import * as Y from 'yjs'
import { type ClipboardPiece, partOf, pieceOf } from '../../model/clipboard'
import { docFromYdoc, emptySceneState } from '../../model/convert'
import { prose } from '../../model/prose'
import { statsOf } from '../../model/text'
import { manuscriptOrder } from '../../model/tree'
import type {
	NodeId,
	NodePatch,
	NodeRow,
	ProjectId,
	ProjectMeta,
	SceneId,
	SceneStats,
} from '../../model/types'
import type {
	Bookmark,
	ClipboardPart,
	NewNode,
	SnapshotKind,
	SnapshotMeta,
	StorageClient,
	StorageError,
	StorageErrorCode,
	StorageEvent,
	StoredDoc,
	UpdateToStore,
} from '../protocol'
import { localDay } from '../worker/env'

/** A rejected request of the memory client: an Error that is also a StorageError. */
export class MemoryStorageError extends Error implements StorageError {
	readonly code: StorageErrorCode
	constructor(code: StorageErrorCode, message: string) {
		super(message)
		this.name = 'MemoryStorageError'
		this.code = code
	}
}

/** One appendUpdate the client received, in arrival order. */
export interface SentUpdate {
	sceneId: SceneId
	seq: number
	bytes: Uint8Array
}

interface StoredScene {
	state: Uint8Array
	seq: number // last sequence number folded into state
	log: Map<number, Uint8Array>
}

interface StoredSnapshot {
	meta: SnapshotMeta
	state: Uint8Array
}

export interface MemoryClientOptions {
	/** Commit queued updates by themselves (a macrotask after they arrive). Default true. */
	autoCommit?: boolean
}

const DEFAULT_META: Omit<ProjectMeta, 'projectId' | 'title' | 'lang' | 'createdAt'> = {
	profile: 'prose',
	lastPosition: null,
	lastBackupAt: null,
	changedSinceBackup: false,
	targetWords: null,
	targetDaily: null,
	manuscript: {
		byline: '',
		contact: '',
		surname: '',
		titleKeyword: '',
		font: 'modern',
		endMark: true,
	},
}

type Method = keyof StorageClient

function clone<T>(value: T): T {
	return structuredClone(value)
}

function statsOfState(state: Uint8Array, updates: Iterable<Uint8Array> = []): SceneStats {
	const ydoc = new Y.Doc()
	Y.applyUpdate(ydoc, state)
	for (const update of updates) Y.applyUpdate(ydoc, update)
	try {
		return statsOf(docFromYdoc(ydoc, prose))
	} finally {
		ydoc.destroy()
	}
}

export class MemoryStorageClient implements StorageClient {
	/** Every appendUpdate received, in order, including ones sent while closed. */
	readonly sent: SentUpdate[] = []
	/** The size of every appendUpdates received, in order. */
	readonly batches: number[] = []
	/** Every closeDoc received, in order. */
	readonly closed: SceneId[] = []
	/** Number of calls per method. */
	readonly calls = new Map<Method, number>()
	autoCommit: boolean

	private projectId: ProjectId | null = null
	private meta: ProjectMeta | null = null
	private nodes = new Map<NodeId, NodeRow>()
	private docs = new Map<SceneId, StoredScene>()
	private snapshots = new Map<string, StoredSnapshot>()
	private bookmarks = new Map<string, Bookmark>()
	private queue: SentUpdate[] = []
	private commitTimer: ReturnType<typeof setTimeout> | null = null
	private listeners = new Set<(e: StorageEvent) => void>()
	private failures = new Map<Method, StorageError[]>()
	private lockWaiting = false
	private lockRelease: (() => void) | null = null
	private changeCount = 0
	/** daily_words: day to the manuscript total before the day's first compaction and after its
	 * latest one, as compaction keeps it in the worker. */
	private daily = new Map<string, { startWords: number; endWords: number }>()
	/** The clock exportBackup and the daily counter read; tests may replace it. */
	now: () => number = () => Date.now()

	constructor(options: MemoryClientOptions = {}) {
		this.autoCommit = options.autoCommit ?? true
	}

	// ------------------------------------------------------------ test controls

	/** The next call of method rejects with this error (calls queue up in order). */
	failNext(method: Method, code: StorageErrorCode = 'io', message = `injected ${method} failure`) {
		const list = this.failures.get(method) ?? []
		list.push({ code, message })
		this.failures.set(method, list)
	}

	/** Emits an event to every listener. */
	emit(event: StorageEvent): void {
		for (const listener of [...this.listeners]) listener(event)
	}

	/** Emits `write-error` and keeps the queue (as the worker does before it retries). */
	emitWriteError(code: StorageErrorCode = 'io', sceneId?: SceneId, attempts = 1): void {
		this.emit({
			type: 'write-error',
			error: { code, message: `injected ${code}` },
			attempts,
			...(sceneId ? { sceneId } : {}),
		})
	}

	/** Drops the queued updates of a scene up to seq and emits `discarded`. */
	emitDiscarded(sceneId: SceneId, seq: number): void {
		this.queue = this.queue.filter((u) => u.sceneId !== sceneId || u.seq > seq)
		this.emit({ type: 'discarded', sceneId, seq })
	}

	/** The next open waits, emitting `lock-waiting`, until unlock() is called. */
	lock(): void {
		this.lockWaiting = true
	}

	unlock(): void {
		this.lockWaiting = false
		this.lockRelease?.()
		this.lockRelease = null
	}

	/** Updates received but not committed yet. */
	queued(): readonly SentUpdate[] {
		return this.queue
	}

	/** The tree as stored. */
	rows(): NodeRow[] {
		return [...this.nodes.values()].map(clone)
	}

	/** The stored meta. */
	storedMeta(): ProjectMeta | null {
		return this.meta ? clone(this.meta) : null
	}

	/** A scene's stored state with its log applied, as a Y.Doc the caller destroys. */
	storedYdoc(sceneId: SceneId): Y.Doc | null {
		const scene = this.docs.get(sceneId)
		if (!scene) return null
		const ydoc = new Y.Doc()
		Y.applyUpdate(ydoc, scene.state)
		for (const seq of [...scene.log.keys()].sort((a, b) => a - b)) {
			const bytes = scene.log.get(seq)
			if (bytes) Y.applyUpdate(ydoc, bytes)
		}
		return ydoc
	}

	/** The highest stored sequence number of a scene (state or log), or -1. */
	storedSeq(sceneId: SceneId): number {
		const scene = this.docs.get(sceneId)
		if (!scene) return -1
		return Math.max(scene.seq, ...scene.log.keys())
	}

	/** Commits the queue now, with the checks of architecture.md section 6.4 step 3. */
	commit(): void {
		if (this.commitTimer) clearTimeout(this.commitTimer)
		this.commitTimer = null
		const batch = this.queue
		this.queue = []
		const durable = new Map<SceneId, number>()
		const discarded = new Map<SceneId, number>()
		const invalid = new Set<SceneId>()
		for (const update of batch) {
			if (invalid.has(update.sceneId)) continue
			const scene = this.docs.get(update.sceneId)
			if (!scene || !this.nodes.has(update.sceneId)) {
				discarded.set(update.sceneId, Math.max(discarded.get(update.sceneId) ?? 0, update.seq))
				continue
			}
			if (update.seq > scene.seq) {
				const existing = scene.log.get(update.seq)
				if (existing && !sameBytes(existing, update.bytes)) {
					invalid.add(update.sceneId)
					durable.delete(update.sceneId)
					continue
				}
				if (!existing) {
					scene.log.set(update.seq, update.bytes)
					this.changed()
				}
			}
			durable.set(update.sceneId, Math.max(durable.get(update.sceneId) ?? 0, update.seq))
		}
		for (const [sceneId, seq] of discarded) this.emit({ type: 'discarded', sceneId, seq })
		for (const sceneId of invalid) {
			this.emit({
				type: 'write-error',
				error: { code: 'invalid', message: 'two changes claim one sequence number' },
				attempts: 1,
				sceneId,
			})
		}
		for (const [sceneId, seq] of durable) this.emit({ type: 'durable', sceneId, seq })
	}

	/** Folds a scene's log into its state and emits `scene-stats`. */
	compact(sceneId: SceneId): void {
		const scene = this.docs.get(sceneId)
		const node = this.nodes.get(sceneId)
		if (!scene || !node || scene.log.size === 0) return
		const seqs = [...scene.log.keys()].sort((a, b) => a - b)
		scene.state = Y.mergeUpdates([scene.state, ...seqs.map((s) => scene.log.get(s) as Uint8Array)])
		scene.seq = seqs[seqs.length - 1] as number
		scene.log.clear()
		const stats = statsOfState(scene.state)
		this.counted(() => Object.assign(node, stats))
		this.emit({ type: 'scene-stats', sceneId, ...stats })
	}

	// ------------------------------------------------------------ helpers

	/** As the worker's countedChange (compact.ts): today's row starts before the day's first
	 * change, and its end follows every change. */
	private counted(change: () => void): void {
		const day = localDay(this.now())
		const row = this.daily.get(day) ?? { startWords: this.manuscriptWords(), endWords: 0 }
		change()
		this.daily.set(day, { startWords: row.startWords, endWords: this.manuscriptWords() })
	}

	/** The stored word total of the manuscript (compact.ts, manuscriptWords). */
	private manuscriptWords(): number {
		let total = 0
		for (const id of manuscriptOrder(this.nodes.values())) total += this.nodes.get(id)?.words ?? 0
		return total
	}

	private count(method: Method): void {
		this.calls.set(method, (this.calls.get(method) ?? 0) + 1)
	}

	/** Counts the call, then throws an injected failure or `invalid` when no project is open. */
	private async enter(method: Method, needsProject = true): Promise<void> {
		this.count(method)
		await Promise.resolve()
		const failure = this.failures.get(method)?.shift()
		if (failure) throw new MemoryStorageError(failure.code, failure.message)
		if (needsProject && this.projectId === null) {
			throw new MemoryStorageError('invalid', 'no project is open')
		}
	}

	private changed(): void {
		if (this.meta) this.meta.changedSinceBackup = true
		this.changeCount++
	}

	private scheduleCommit(): void {
		if (!this.autoCommit || this.commitTimer) return
		this.commitTimer = setTimeout(() => this.commit(), 0)
	}

	private node(id: NodeId): NodeRow {
		const node = this.nodes.get(id)
		if (!node) throw new MemoryStorageError('not-found', `no node ${id}`)
		return node
	}

	private descendants(ids: NodeId[]): Set<NodeId> {
		const found = new Set(ids.filter((id) => this.nodes.has(id)))
		let grew = true
		while (grew) {
			grew = false
			for (const node of this.nodes.values()) {
				if (node.parentId !== null && found.has(node.parentId) && !found.has(node.id)) {
					found.add(node.id)
					grew = true
				}
			}
		}
		return found
	}

	// ------------------------------------------------------------ lifecycle

	async open(p: Parameters<StorageClient['open']>[0]): Promise<ProjectMeta> {
		await this.enter('open', false)
		if (this.projectId !== null) {
			throw new MemoryStorageError('invalid', 'a project is already open; close it first')
		}
		if (p.importFrom) {
			throw new MemoryStorageError('corrupt', 'the memory client cannot import backup files')
		}
		if (this.lockWaiting) {
			this.emit({ type: 'lock-waiting' })
			await new Promise<void>((resolve) => {
				this.lockRelease = resolve
			})
		}
		if (p.create) {
			const now = Date.now()
			this.meta = {
				...clone(DEFAULT_META),
				projectId: p.projectId,
				title: p.create.title,
				lang: p.create.lang,
				createdAt: now,
			}
			this.nodes.clear()
			this.docs.clear()
			const id = crypto.randomUUID()
			this.nodes.set(id, {
				id,
				parentId: null,
				ord: 'a0',
				kind: 'scene',
				title: '',
				synopsis: '',
				status: 'none',
				labels: [],
				words: 0,
				chars: 0,
				blocks: 1,
				createdAt: now,
				updatedAt: now,
				trashedAt: null,
			})
			this.docs.set(id, { state: emptySceneState(prose), seq: 0, log: new Map() })
		} else if (!this.meta || this.meta.projectId !== p.projectId) {
			throw new MemoryStorageError('not-found', `no project ${p.projectId}`)
		}
		this.projectId = p.projectId
		return clone(this.meta as ProjectMeta)
	}

	async flush(): Promise<void> {
		await this.enter('flush')
		this.commit()
		for (const id of this.docs.keys()) this.compact(id)
	}

	async close(): Promise<void> {
		this.count('close')
		if (this.projectId === null) return
		this.commit()
		for (const id of this.docs.keys()) this.compact(id)
		this.projectId = null
	}

	/** Simulates a new worker: drops the queue (as a terminated worker would), then emits
	 * `restarted`. */
	async restart(): Promise<void> {
		await this.enter('restart')
		if (this.commitTimer) clearTimeout(this.commitTimer)
		this.commitTimer = null
		this.queue = []
		this.emit({ type: 'restarted', meta: clone(this.meta as ProjectMeta) })
	}

	on(listener: (e: StorageEvent) => void): () => void {
		this.listeners.add(listener)
		return () => {
			this.listeners.delete(listener)
		}
	}

	// ------------------------------------------------------------ tree

	async loadTree(): Promise<NodeRow[]> {
		await this.enter('loadTree')
		return this.rows()
	}

	async createNodes(nodes: NewNode[], options: { asDayStart?: boolean } = {}): Promise<void> {
		await this.enter('createNodes')
		for (const node of nodes) {
			if (this.nodes.has(node.id)) throw new MemoryStorageError('invalid', `node ${node.id} exists`)
			if (node.parentId !== null && !this.nodes.has(node.parentId)) {
				if (!nodes.some((n) => n.id === node.parentId)) {
					throw new MemoryStorageError('invalid', `no parent ${node.parentId}`)
				}
			}
		}
		const insert = () => {
			for (const { state, ...row } of nodes) {
				const stored = clone(row)
				this.nodes.set(row.id, stored)
				if (row.kind === 'scene') {
					const initial = state ?? emptySceneState(prose)
					this.docs.set(row.id, { state: initial, seq: 0, log: new Map() })
					Object.assign(stored, statsOfState(initial))
				}
			}
		}
		if (options.asDayStart === true) {
			insert()
			const total = this.manuscriptWords()
			this.daily.set(localDay(this.now()), { startWords: total, endWords: total })
		} else this.counted(insert)
		this.changed()
	}

	async updateNode(id: NodeId, patch: NodePatch): Promise<void> {
		await this.enter('updateNode')
		Object.assign(this.node(id), clone(patch), { updatedAt: Date.now() })
		this.changed()
	}

	async moveNode(id: NodeId, parentId: NodeId | null, ord: string): Promise<void> {
		await this.enter('moveNode')
		const node = this.node(id)
		if (parentId !== null) {
			const parent = this.node(parentId)
			if (parent.kind !== 'folder') throw new MemoryStorageError('invalid', 'parent is a scene')
			if (this.descendants([id]).has(parentId)) {
				throw new MemoryStorageError('invalid', 'a folder cannot move into itself')
			}
		}
		this.counted(() => {
			node.parentId = parentId
			node.ord = ord
			node.updatedAt = Date.now()
		})
		this.changed()
	}

	async trashNode(id: NodeId): Promise<void> {
		await this.enter('trashNode')
		this.counted(() => {
			this.node(id).trashedAt = Date.now()
		})
		this.changed()
	}

	async restoreNode(id: NodeId): Promise<void> {
		await this.enter('restoreNode')
		this.counted(() => {
			this.node(id).trashedAt = null
		})
		this.changed()
	}

	async purgeNodes(ids: NodeId[]): Promise<void> {
		await this.enter('purgeNodes')
		this.commit()
		this.counted(() => this.purge(ids))
		this.changed()
	}

	private purge(ids: NodeId[]): void {
		for (const id of this.descendants(ids)) {
			this.nodes.delete(id)
			this.docs.delete(id)
			for (const [key, snap] of this.snapshots) {
				if (snap.meta.sceneId === id) this.snapshots.delete(key)
			}
			for (const [key, mark] of this.bookmarks) {
				if (mark.sceneId === id) this.bookmarks.delete(key)
			}
		}
	}

	// ------------------------------------------------------------ documents

	async openDocs(sceneIds: SceneId[]): Promise<StoredDoc[]> {
		await this.enter('openDocs')
		return sceneIds.map((sceneId) => {
			const scene = this.docs.get(sceneId)
			if (!scene) throw new MemoryStorageError('not-found', `no scene ${sceneId}`)
			const seqs = [...scene.log.keys()].sort((a, b) => a - b)
			return {
				sceneId,
				state: scene.state.slice(),
				updates: seqs.map((s) => (scene.log.get(s) as Uint8Array).slice()),
				lastSeq: seqs.length > 0 ? (seqs[seqs.length - 1] as number) : scene.seq,
			}
		})
	}

	appendUpdate(sceneId: SceneId, seq: number, bytes: Uint8Array): void {
		this.count('appendUpdate')
		const update = { sceneId, seq, bytes: bytes.slice() }
		this.sent.push(update)
		if (this.projectId === null) return
		this.queue.push(update)
		this.scheduleCommit()
	}

	appendUpdates(updates: UpdateToStore[]): void {
		this.count('appendUpdates')
		this.batches.push(updates.length)
		const copies = updates.map((u) => ({ sceneId: u.sceneId, seq: u.seq, bytes: u.bytes.slice() }))
		this.sent.push(...copies)
		if (this.projectId === null) return
		this.queue.push(...copies)
		this.scheduleCommit()
	}

	closeDoc(sceneId: SceneId): void {
		this.count('closeDoc')
		this.closed.push(sceneId)
		if (this.projectId === null) return
		this.commit()
		this.compact(sceneId)
	}

	async clipboardContent(parts: ClipboardPart[]): Promise<ClipboardPiece[]> {
		await this.enter('clipboardContent')
		this.commit()
		return parts.map((part) => {
			const scene = this.docs.get(part.sceneId)
			if (!scene) throw new MemoryStorageError('not-found', `no scene ${part.sceneId}`)
			const ydoc = new Y.Doc()
			Y.applyUpdate(ydoc, scene.state)
			for (const update of scene.log.values()) Y.applyUpdate(ydoc, update)
			try {
				return pieceOf(partOf(docFromYdoc(ydoc, prose), part))
			} finally {
				ydoc.destroy()
			}
		})
	}

	// ------------------------------------------------------------ search (package 09)

	async search(): Promise<never> {
		await this.enter('search')
		throw new MemoryStorageError('not-implemented', 'search')
	}

	async searchScene(): Promise<never> {
		await this.enter('searchScene')
		throw new MemoryStorageError('not-implemented', 'searchScene')
	}

	async allText(): Promise<never> {
		await this.enter('allText')
		throw new MemoryStorageError('not-implemented', 'allText')
	}

	// ------------------------------------------------------------ snapshots

	async createSnapshot(sceneId: SceneId, kind: SnapshotKind, name?: string): Promise<SnapshotMeta> {
		await this.enter('createSnapshot')
		this.commit()
		const ydoc = this.storedYdoc(sceneId)
		if (!ydoc) throw new MemoryStorageError('not-found', `no scene ${sceneId}`)
		const state = Y.encodeStateAsUpdate(ydoc)
		ydoc.destroy()
		const meta: SnapshotMeta = {
			id: crypto.randomUUID(),
			sceneId,
			createdAt: Date.now(),
			kind,
			name: name ?? null,
			words: statsOfState(state).words,
		}
		this.snapshots.set(meta.id, { meta, state })
		this.changed()
		return clone(meta)
	}

	async listSnapshots(sceneId: SceneId): Promise<SnapshotMeta[]> {
		await this.enter('listSnapshots')
		return [...this.snapshots.values()]
			.filter((s) => s.meta.sceneId === sceneId)
			.map((s) => clone(s.meta))
			.sort((a, b) => b.createdAt - a.createdAt)
	}

	async getSnapshot(id: string): Promise<{ meta: SnapshotMeta; state: Uint8Array }> {
		await this.enter('getSnapshot')
		const snap = this.snapshots.get(id)
		if (!snap) throw new MemoryStorageError('not-found', `no snapshot ${id}`)
		return { meta: clone(snap.meta), state: snap.state.slice() }
	}

	async renameSnapshot(id: string, name: string): Promise<void> {
		await this.enter('renameSnapshot')
		const snap = this.snapshots.get(id)
		if (!snap) throw new MemoryStorageError('not-found', `no snapshot ${id}`)
		snap.meta.name = name
		this.changed()
	}

	async deleteSnapshot(id: string): Promise<void> {
		await this.enter('deleteSnapshot')
		this.snapshots.delete(id)
		this.changed()
	}

	// ------------------------------------------------------------ bookmarks

	async listBookmarks(): Promise<Bookmark[]> {
		await this.enter('listBookmarks')
		// Live scenes only, in manuscript order, then by offset (as the worker lists them).
		const order = new Map(manuscriptOrder(this.nodes.values()).map((id, i) => [id, i]))
		return [...this.bookmarks.values()]
			.filter((b) => order.has(b.sceneId))
			.sort(
				(a, b) =>
					(order.get(a.sceneId) ?? 0) - (order.get(b.sceneId) ?? 0) ||
					a.offset - b.offset ||
					a.createdAt - b.createdAt ||
					(a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
			)
			.map(clone)
	}

	async putBookmark(b: Bookmark): Promise<void> {
		await this.enter('putBookmark')
		this.bookmarks.set(b.id, clone(b))
		this.changed()
	}

	async deleteBookmark(id: string): Promise<void> {
		await this.enter('deleteBookmark')
		this.bookmarks.delete(id)
		this.changed()
	}

	// ------------------------------------------------------------ settings and counters

	async getMeta(): Promise<ProjectMeta> {
		await this.enter('getMeta')
		return clone(this.meta as ProjectMeta)
	}

	async setMeta(patch: Partial<ProjectMeta>): Promise<void> {
		await this.enter('setMeta')
		const meta = this.meta as ProjectMeta
		const { projectId: _id, profile: _profile, createdAt: _created, ...rest } = clone(patch)
		Object.assign(meta, rest)
		if (Object.keys(rest).some((key) => key !== 'lastPosition')) this.changed()
	}

	async wordsToday(): Promise<{ day: string; startWords: number; endWords: number }> {
		await this.enter('wordsToday')
		const day = localDay(this.now())
		const row = this.daily.get(day)
		if (row) return { day, ...row }
		const total = this.manuscriptWords()
		return { day, startWords: total, endWords: total }
	}

	// ------------------------------------------------------------ backup and diagnostics

	/** Commits and compacts like the worker; the bytes are the stamped meta as JSON, not a
	 * database file. The stored meta is not changed. */
	async exportBackup(): Promise<{ bytes: Uint8Array; exportedAt: number; token: number }> {
		await this.enter('exportBackup')
		this.commit()
		for (const sceneId of this.docs.keys()) this.compact(sceneId)
		const exportedAt = this.now()
		const stamped = { ...clone(this.meta as ProjectMeta), lastBackupAt: exportedAt }
		stamped.changedSinceBackup = false
		return {
			bytes: new TextEncoder().encode(JSON.stringify(stamped)),
			exportedAt,
			token: this.changeCount,
		}
	}

	async markBackedUp(b: { exportedAt: number; token: number }): Promise<void> {
		await this.enter('markBackedUp')
		const meta = this.meta as ProjectMeta
		if (meta.lastBackupAt === null || b.exportedAt >= meta.lastBackupAt) {
			meta.lastBackupAt = b.exportedAt
		}
		if (b.token === this.changeCount) meta.changedSinceBackup = false
	}

	async stats(): Promise<{
		bytes: number
		freeBytes: number
		schemaVersion: number
		sqliteVersion: string
	}> {
		await this.enter('stats')
		let bytes = 0
		for (const scene of this.docs.values()) {
			bytes += scene.state.length
			for (const update of scene.log.values()) bytes += update.length
		}
		return { bytes, freeBytes: 0, schemaVersion: 1, sqliteVersion: 'memory' }
	}

	async check(): Promise<{ ok: boolean; detail: string }> {
		await this.enter('check')
		return { ok: true, detail: 'ok' }
	}

	/** Not a database file: the stored meta as JSON, for tests of the download. */
	async projectFile(projectId: ProjectId): Promise<Uint8Array> {
		await this.enter('projectFile', false)
		if (projectId !== this.projectId || !this.meta) {
			throw new MemoryStorageError('not-found', `no project ${projectId}`)
		}
		return new TextEncoder().encode(JSON.stringify(this.meta))
	}

	async checkProject(projectId: ProjectId): Promise<{ ok: boolean; detail: string }> {
		await this.enter('checkProject', false)
		if (projectId !== this.projectId || !this.meta) {
			throw new MemoryStorageError('not-found', `no project ${projectId}`)
		}
		return { ok: true, detail: 'ok' }
	}
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
	return true
}

/** A memory client with a project already created and open. */
export async function openMemoryProject(
	options: MemoryClientOptions & { title?: string; lang?: string } = {},
): Promise<{ client: MemoryStorageClient; meta: ProjectMeta }> {
	const client = new MemoryStorageClient(options)
	const meta = await client.open({
		projectId: crypto.randomUUID(),
		create: { title: options.title ?? 'Test', lang: options.lang ?? 'en' },
	})
	return { client, meta }
}
