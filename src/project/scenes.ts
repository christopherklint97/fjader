// The SceneStore (architecture.md section 7): the Y.Doc of every loaded scene, the write path's
// main-thread half (section 6.4 steps 1 and 8), and the save state.
import type { Node as PMNode } from 'prosemirror-model'
import type { Transform } from 'prosemirror-transform'
import { updateYFragment, ySyncPluginKey } from 'y-prosemirror'
import * as Y from 'yjs'
import { BODY, docFromYdoc, ydocFromStored } from '../model/convert'
import type { FormatProfile } from '../model/profile'
import type { SceneId, SceneStats } from '../model/types'
import type {
	StorageClient,
	StorageErrorCode,
	StorageEvent,
	StoredDoc,
	UpdateToStore,
} from '../storage/protocol'
import { fragmentStats, fragmentText } from './fragment-text'
import type { EditOrigin, MountedScene, SaveProblem, SceneDoc, SceneStore } from './types'
import type { ProjectUndo } from './undo'

/** Steps closer together than this in one scene are one undo step (section 8.5). */
export const CAPTURE_TIMEOUT_MS = 500
/** How many prefetched scenes' stored bytes are kept before the oldest are dropped. */
const PREFETCH_LIMIT = 400

interface Held {
	seq: number
	bytes: Uint8Array
}

interface Loaded {
	doc: SceneDoc
	refs: number
	nextSeq: number
	held: Held[]
	stopUpdates(): void
}

export interface SceneStoreDeps {
	storage: StorageClient
	profile: FormatProfile
	undo: ProjectUndo
}

/** The SceneStore plus what the undo coordinator reads. */
export interface ProjectScenes extends SceneStore {
	/** The plain text of a loaded scene, or null when it is not in memory. */
	textOf(sceneId: SceneId): string | null
	/** How many updates are held: sent, and not yet durable or discarded. */
	heldCount(): number
}

/** Write failures that retrying does not cure: they stay until storage reports a write again
 * (quota, after space was freed) or for the session (corrupt). Section 12 gives each a screen. */
const LASTING: ReadonlySet<StorageErrorCode> = new Set(['corrupt', 'quota'])

export function createSceneStore({ storage, profile, undo }: SceneStoreDeps): ProjectScenes {
	const loaded = new Map<SceneId, Loaded>()
	const stored = new Map<SceneId, StoredDoc>()
	const inflight = new Map<SceneId, Promise<StoredDoc>>()
	const mounted = new Map<SceneId, MountedScene>()
	const listeners = new Set<() => void>()
	const changeListeners = new Set<(sceneId: SceneId) => void>()

	let stopped = false
	/** A lasting failure (LASTING), or null. */
	let lasting: 'corrupt' | 'quota' | null = null
	const invalid = new Set<SceneId>()
	const retrying = new Set<SceneId>()
	/** A write-error that named no scene: the scenes that must report durable before it clears,
	 * or 'any' when none held updates at the time. */
	let globalRetry: Set<SceneId> | null = null
	/** Scenes dropped before a purge: a prefetch or load still in flight must not bring them back. */
	const dropped = new Set<SceneId>()
	let destroyed = false
	/** While `together` runs: the updates made meanwhile, in order, sent when it ends. */
	let batch: Map<Held, SceneId> | null = null
	let batchDepth = 0

	// ------------------------------------------------------------------ save state

	const currentProblem = (): SaveProblem | null => {
		if (stopped) return { kind: 'stopped' }
		if (lasting) return { kind: 'storage', code: lasting }
		if (invalid.size > 0) return { kind: 'invalid', sceneIds: [...invalid] }
		if (retrying.size > 0 || globalRetry !== null) return { kind: 'retrying' }
		return null
	}
	/** The same object while the problem is unchanged, so that React can compare it. */
	let lastProblem: SaveProblem | null = null
	const problem = (): SaveProblem | null => {
		const next = currentProblem()
		if (JSON.stringify(next) !== JSON.stringify(lastProblem)) lastProblem = next
		return lastProblem
	}

	const state = (): 'saved' | 'saving' | 'error' => {
		if (problem()) return 'error'
		for (const entry of loaded.values()) if (entry.held.length > 0) return 'saving'
		return 'saved'
	}

	let lastKey = ''
	const stateKey = () => `${state()}|${JSON.stringify(problem())}`
	/** Notifies subscribers when the save state or its problem changed, not on every save. */
	const notify = () => {
		const key = stateKey()
		if (key === lastKey) return
		lastKey = key
		for (const listener of [...listeners]) listener()
	}
	lastKey = stateKey()

	// ------------------------------------------------------------------ loading

	const fetch = (sceneId: SceneId): Promise<StoredDoc> => {
		const ready = stored.get(sceneId)
		if (ready) return Promise.resolve(ready)
		const pending = inflight.get(sceneId)
		if (pending) return pending
		const request = storage.openDocs([sceneId]).then(([doc]) => {
			if (dropped.has(sceneId)) throw new Error(`the scene ${sceneId} was deleted`)
			if (!doc) throw new Error(`storage returned no document for ${sceneId}`)
			return doc
		})
		inflight.set(sceneId, request)
		const done = () => {
			if (inflight.get(sceneId) === request) inflight.delete(sceneId)
		}
		request.then(done, done)
		return request
	}

	const evictIfIdle = (sceneId: SceneId) => {
		const entry = loaded.get(sceneId)
		if (!entry || entry.refs > 0 || entry.held.length > 0) return
		if (mounted.has(sceneId) || undo.hasHistory(sceneId)) return
		destroyEntry(sceneId, entry)
		if (!destroyed) storage.closeDoc(sceneId)
	}

	const destroyEntry = (sceneId: SceneId, entry: Loaded) => {
		loaded.delete(sceneId)
		undo.detach(sceneId)
		entry.stopUpdates()
		entry.doc.undo.destroy()
		entry.doc.ydoc.destroy()
	}

	const load = (sceneId: SceneId, bytes: StoredDoc): Loaded => {
		stored.delete(sceneId)
		const ydoc = ydocFromStored(bytes.state, bytes.updates)
		const body = ydoc.getXmlFragment(BODY)
		const manager = new Y.UndoManager(body, {
			// The binding's transactions and `edit` changes are the writer's; `structure` and
			// `load` are not (section 8.5).
			trackedOrigins: new Set<unknown>([ySyncPluginKey, 'edit']),
			captureTimeout: CAPTURE_TIMEOUT_MS,
		})
		const entry: Loaded = {
			doc: { sceneId, ydoc, body, undo: manager },
			refs: 0,
			nextSeq: bytes.lastSeq + 1,
			held: [],
			stopUpdates: () => {},
		}
		const onUpdate = (update: Uint8Array, origin: unknown) => {
			if (origin === 'load') return
			const seq = entry.nextSeq++
			const held = { seq, bytes: update }
			entry.held.push(held)
			if (batch) batch.set(held, sceneId)
			else storage.appendUpdate(sceneId, seq, update)
			for (const listener of [...changeListeners]) listener(sceneId)
			notify()
		}
		ydoc.on('update', onUpdate)
		entry.stopUpdates = () => ydoc.off('update', onUpdate)
		loaded.set(sceneId, entry)
		undo.attach(sceneId, manager)
		return entry
	}

	// ------------------------------------------------------------------ storage events

	const settle = (sceneId: SceneId, seq: number) => {
		const entry = loaded.get(sceneId)
		if (entry) entry.held = entry.held.filter((h) => h.seq > seq)
	}

	const onEvent = (event: StorageEvent) => {
		switch (event.type) {
			case 'durable': {
				settle(event.sceneId, event.seq)
				retrying.delete(event.sceneId)
				// A write went through: space was freed.
				if (lasting === 'quota') lasting = null
				if (globalRetry) {
					globalRetry.delete(event.sceneId)
					if (globalRetry.size === 0) globalRetry = null
				}
				evictIfIdle(event.sceneId)
				break
			}
			case 'discarded':
				settle(event.sceneId, event.seq)
				evictIfIdle(event.sceneId)
				break
			case 'write-error': {
				const { code } = event.error
				if (LASTING.has(code) && lasting !== 'corrupt') lasting = code as 'corrupt' | 'quota'
				if (code === 'invalid' && event.sceneId) invalid.add(event.sceneId)
				else if (event.sceneId) retrying.add(event.sceneId)
				else {
					// Retrying clears once every scene that held updates has reported durable.
					// With nothing held there is nothing to wait for.
					const waiting = new Set<SceneId>()
					for (const [id, entry] of loaded) if (entry.held.length > 0) waiting.add(id)
					if (waiting.size > 0) globalRetry = waiting
				}
				break
			}
			case 'restarted': {
				// Section 6.4 step 8: every update not yet durable, with its own number, in order;
				// in one message, so that a change across scenes stays whole. Those of a change still
				// being made are sent when it ends.
				const resend: UpdateToStore[] = []
				for (const [sceneId, entry] of loaded) {
					for (const held of entry.held) {
						if (!batch?.has(held)) resend.push({ sceneId, seq: held.seq, bytes: held.bytes })
					}
				}
				if (resend.length > 0) storage.appendUpdates(resend)
				break
			}
			case 'stopped':
				stopped = true
				break
			default:
				return
		}
		notify()
	}
	const stopEvents = storage.on(onEvent)
	const stopUndo = undo.subscribe(() => {
		for (const [id, entry] of loaded) if (entry.refs === 0) evictIfIdle(id)
	})

	// ------------------------------------------------------------------ the store

	const store: ProjectScenes = {
		prefetch(sceneIds) {
			const wanted = [...new Set(sceneIds)].filter(
				(id) => !loaded.has(id) && !stored.has(id) && !inflight.has(id) && !dropped.has(id),
			)
			if (wanted.length === 0) return
			const request = storage.openDocs(wanted)
			for (const id of wanted) {
				const one = request.then((docs) => {
					const doc = docs.find((d) => d.sceneId === id)
					if (!doc) throw new Error(`storage returned no document for ${id}`)
					return doc
				})
				inflight.set(id, one)
				one.then(
					(doc) => {
						if (inflight.get(id) === one) inflight.delete(id)
						if (destroyed || loaded.has(id) || dropped.has(id)) return
						stored.set(id, doc)
						// Keep the prefetch cache bounded: drop the oldest entries.
						while (stored.size > PREFETCH_LIMIT) {
							const oldest = stored.keys().next().value
							if (oldest === undefined) break
							stored.delete(oldest)
						}
					},
					() => {
						if (inflight.get(id) === one) inflight.delete(id)
					},
				)
			}
		},

		has: (sceneId) => loaded.has(sceneId) || stored.has(sceneId),

		async acquire(sceneId) {
			let entry = loaded.get(sceneId)
			if (!entry) {
				if (dropped.has(sceneId)) throw new Error(`the scene ${sceneId} was deleted`)
				const bytes = await fetch(sceneId)
				if (destroyed) throw new Error('the project is closed')
				if (dropped.has(sceneId)) throw new Error(`the scene ${sceneId} was deleted`)
				entry = loaded.get(sceneId) ?? load(sceneId, bytes)
			}
			entry.refs++
			return entry.doc
		},

		acquireNow(sceneId) {
			let entry = loaded.get(sceneId)
			if (!entry) {
				const bytes = stored.get(sceneId)
				if (!bytes) return null
				entry = load(sceneId, bytes)
			}
			entry.refs++
			return entry.doc
		},

		release(sceneId) {
			const entry = loaded.get(sceneId)
			if (!entry) return
			entry.refs = Math.max(0, entry.refs - 1)
			evictIfIdle(sceneId)
		},

		async apply(sceneId, origin: EditOrigin, edit: (doc: PMNode) => Transform) {
			const doc = await store.acquire(sceneId)
			try {
				const editor = mounted.get(sceneId)
				if (editor && origin === 'edit') {
					editor.apply(edit)
					return
				}
				const tr = edit(docFromYdoc(doc.ydoc, profile))
				if (!tr.docChanged) return
				doc.ydoc.transact(() => {
					updateYFragment(doc.ydoc, doc.body, tr.doc, { mapping: new Map(), isOMark: new Map() })
				}, origin)
			} finally {
				store.release(sceneId)
			}
		},

		async together(fn) {
			batchDepth++
			batch ??= new Map()
			try {
				return await fn()
			} finally {
				batchDepth--
				if (batchDepth === 0) {
					const updates = batch
					batch = null
					if (updates.size > 0 && !destroyed) {
						storage.appendUpdates(
							[...updates].map(([held, sceneId]) => ({
								sceneId,
								seq: held.seq,
								bytes: held.bytes,
							})),
						)
					}
				}
			}
		},

		saveState: state,

		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},

		mount(sceneId, editor) {
			mounted.set(sceneId, editor)
			return () => {
				if (mounted.get(sceneId) !== editor) return
				mounted.delete(sceneId)
				evictIfIdle(sceneId)
			}
		},

		saveProblem: problem,

		onChange(listener) {
			changeListeners.add(listener)
			return () => {
				changeListeners.delete(listener)
			}
		},

		loadedTexts() {
			return [...loaded].map(([sceneId, entry]) => ({
				sceneId,
				text: fragmentText(entry.doc.body, profile.schema),
			}))
		},

		heldCount() {
			let count = 0
			for (const entry of loaded.values()) count += entry.held.length
			return count
		},
		textOf(sceneId) {
			const entry = loaded.get(sceneId)
			return entry ? fragmentText(entry.doc.body, profile.schema) : null
		},

		liveStats(sceneId): SceneStats | undefined {
			const entry = loaded.get(sceneId)
			return entry ? fragmentStats(entry.doc.body, profile.schema) : undefined
		},

		drop(sceneIds) {
			for (const id of sceneIds) {
				dropped.add(id)
				const entry = loaded.get(id)
				if (entry) destroyEntry(id, entry)
				stored.delete(id)
				inflight.delete(id)
				mounted.delete(id)
				invalid.delete(id)
				retrying.delete(id)
				if (globalRetry) {
					globalRetry.delete(id)
					if (globalRetry.size === 0) globalRetry = null
				}
			}
			notify()
		},

		destroy() {
			if (destroyed) return
			destroyed = true
			stopEvents()
			stopUndo()
			for (const [id, entry] of [...loaded]) destroyEntry(id, entry)
			stored.clear()
			inflight.clear()
			mounted.clear()
			listeners.clear()
			changeListeners.clear()
		},
	}
	return store
}
