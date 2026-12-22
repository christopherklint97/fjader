// The ProjectStore (docs/specs/04-project-state.md, architecture.md section 7): the tree in memory.
// Every tree method changes memory first, notifies, then calls storage; if storage rejects, the
// tree is reloaded from storage and the error is rethrown.
import type { Node as PMNode } from 'prosemirror-model'
import { Transform } from 'prosemirror-transform'
import { docFromYdoc, stateFromDoc } from '../model/convert'
import { compareKeys, keyBetween } from '../model/order'
import type { FormatProfile } from '../model/profile'
import { posAtOffset, statsOf } from '../model/text'
import { manuscriptOrder } from '../model/tree'
import type {
	NodeId,
	NodePatch,
	NodeRow,
	Position,
	ProjectMeta,
	SceneId,
	SceneStats,
} from '../model/types'
import type { NewNode, StorageClient, StorageError, StorageErrorCode } from '../storage/protocol'
import type { ProjectStore, SceneStore, UndoCoordinator } from './types'

/** How often a loaded scene's statistics are recomputed while it changes. */
export const STATS_INTERVAL_MS = 250

/** A request the store refuses before it reaches storage. */
export class ProjectError extends Error implements StorageError {
	readonly code: StorageErrorCode
	constructor(code: StorageErrorCode, message: string) {
		super(message)
		this.name = 'ProjectError'
		this.code = code
	}
}

/** Rejects `mergeWithPrevious` when the scene changed during the merge: its text was copied and
 * the scene kept (so the text is in both scenes). Other `io` rejections mean nothing was copied. */
export class SceneChangedError extends ProjectError {
	constructor() {
		super('io', 'the scene changed during the merge; its text was copied and the scene kept')
	}
}

/** The code of a StorageError-like rejection, or undefined. */
export function errorCode(error: unknown): StorageErrorCode | undefined {
	if (typeof error === 'object' && error !== null && 'code' in error) {
		return (error as { code: StorageErrorCode }).code
	}
	return undefined
}

export interface ProjectStoreDeps {
	storage: StorageClient
	profile: FormatProfile
	scenes: SceneStore
	undo: UndoCoordinator
	meta: ProjectMeta
	rows: NodeRow[]
}

const NONE: readonly never[] = Object.freeze([])

function isEmptyDoc(doc: PMNode): boolean {
	const first = doc.firstChild
	return doc.childCount === 1 && first !== null && first.isTextblock && first.content.size === 0
}

export function createProjectStore(deps: ProjectStoreDeps): ProjectStore & { destroy(): void } {
	const { storage, profile, scenes, undo } = deps
	let meta: ProjectMeta = deps.meta
	let rows = new Map<NodeId, NodeRow>(deps.rows.map((row) => [row.id, row]))

	let version = 0
	let treeVersion = 0
	const listeners = new Set<() => void>()

	// Derived lists, rebuilt at most once per tree change.
	let builtFor = -1
	let childIndex = new Map<NodeId | null, NodeRow[]>()
	let trashedList: NodeRow[] = []
	let order: SceneId[] = []
	let orderIndex = new Map<SceneId, number>()
	let totalFor = -1
	let total = 0

	// Live statistics of loaded scenes, kept until storage reports the compacted figures.
	const live = new Map<SceneId, SceneStats>()
	const statsTimers = new Map<SceneId, { timer: ReturnType<typeof setTimeout>; dirty: boolean }>()

	const notify = () => {
		version++
		for (const listener of [...listeners]) listener()
	}
	const treeChanged = () => {
		treeVersion++
		notify()
	}

	const build = () => {
		if (builtFor === treeVersion) return
		builtFor = treeVersion
		childIndex = new Map()
		trashedList = []
		for (const row of rows.values()) {
			if (row.trashedAt !== null) {
				trashedList.push(row)
				continue
			}
			const list = childIndex.get(row.parentId)
			if (list) list.push(row)
			else childIndex.set(row.parentId, [row])
		}
		for (const list of childIndex.values()) {
			list.sort((a, b) => compareKeys(a.ord, b.ord) || compareKeys(a.id, b.id))
		}
		trashedList.sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0))
		order = manuscriptOrder(rows.values())
		orderIndex = new Map(order.map((id, i) => [id, i]))
	}

	// ------------------------------------------------------------------ storage calls

	let chain: Promise<unknown> = Promise.resolve()
	let pending = 0
	let reloadWanted = false

	const reload = async () => {
		try {
			const fresh = await storage.loadTree()
			rows = new Map(fresh.map((row) => [row.id, row]))
			treeChanged()
		} catch {
			// Storage is failing; the next successful call or reopen brings the tree back in line.
		}
	}

	/** Runs storage calls one after another. After a rejection the tree is reloaded once the
	 * queue is idle, and the rejection reaches the caller only after that reload. */
	const persist = <T>(call: () => Promise<T>): Promise<T> => {
		pending++
		const result = chain.then(call)
		chain = result
			.then(
				() => {},
				() => {
					reloadWanted = true
				},
			)
			.then(async () => {
				pending--
				if (pending === 0 && reloadWanted) {
					reloadWanted = false
					await reload()
				}
			})
		return result.catch(async (error) => {
			let seen: Promise<unknown>
			do {
				seen = chain
				await seen
			} while (seen !== chain)
			throw error
		})
	}

	// ------------------------------------------------------------------ helpers

	const get = (id: NodeId): NodeRow => {
		const row = rows.get(id)
		if (!row) throw new ProjectError('not-found', `no node ${id}`)
		return row
	}

	const checkParent = (parentId: NodeId | null) => {
		if (parentId === null) return
		if (get(parentId).kind !== 'folder')
			throw new ProjectError('invalid', 'a scene has no children')
	}

	/** The order key for a node placed directly after `after` (null: first) among the children of
	 * parentId. Trashed siblings count, so a restored node never shares a key. */
	const ordAfter = (parentId: NodeId | null, after: NodeId | null, moving?: NodeId): string => {
		const siblings = [...rows.values()]
			.filter((row) => row.parentId === parentId && row.id !== moving)
			.sort((a, b) => compareKeys(a.ord, b.ord))
		if (after === null) return keyBetween(null, siblings[0]?.ord ?? null)
		const previous = get(after)
		if (previous.parentId !== parentId || previous.id === moving) {
			throw new ProjectError('invalid', 'the node to insert after is not a child of that parent')
		}
		const next = siblings.find((row) => compareKeys(row.ord, previous.ord) > 0)
		return keyBetween(previous.ord, next?.ord ?? null)
	}

	/** The node and everything below it, trashed or not. */
	const subtree = (ids: Iterable<NodeId>): NodeRow[] => {
		const found = new Map<NodeId, NodeRow>()
		for (const id of ids) {
			const row = rows.get(id)
			if (row) found.set(id, row)
		}
		let grew = true
		while (grew) {
			grew = false
			for (const row of rows.values()) {
				if (row.parentId !== null && found.has(row.parentId) && !found.has(row.id)) {
					found.set(row.id, row)
					grew = true
				}
			}
		}
		return [...found.values()]
	}

	const scenesIn = (list: NodeRow[]) => list.filter((r) => r.kind === 'scene').map((r) => r.id)

	const newRow = (
		kind: NodeRow['kind'],
		parentId: NodeId | null,
		ord: string,
		title: string,
		stats: SceneStats,
	): NodeRow => {
		const now = Date.now()
		return {
			id: crypto.randomUUID(),
			parentId,
			ord,
			kind,
			title,
			synopsis: '',
			status: 'none',
			labels: [],
			...stats,
			createdAt: now,
			updatedAt: now,
			trashedAt: null,
		}
	}

	const emptyDoc = (): PMNode => {
		const doc = profile.schema.topNodeType.createAndFill()
		if (!doc) throw new Error(`profile ${profile.id} has no empty document`)
		return doc
	}

	/** A document that is never empty: no blocks becomes one empty paragraph. */
	const filled = (doc: PMNode): PMNode => (doc.childCount === 0 ? emptyDoc() : doc)

	/** Where a split at offset cuts: inside a top-level text block, the offset itself; inside a
	 * block nested in another (a paragraph in a block quote), the boundary before that block. */
	const splitPoint = (doc: PMNode, offset: number): number => {
		const pos = posAtOffset(doc, offset)
		const $pos = doc.resolve(pos)
		if ($pos.depth <= 1) return pos
		const index = $pos.index(1)
		return index === 0 ? $pos.before(1) : $pos.posAtIndex(index, 1)
	}

	// ------------------------------------------------------------------ live statistics

	const refreshStats = (sceneId: SceneId) => {
		const stats = scenes.liveStats(sceneId)
		if (!stats) return
		const old = live.get(sceneId)
		live.set(sceneId, stats)
		if (
			!old ||
			old.words !== stats.words ||
			old.chars !== stats.chars ||
			old.blocks !== stats.blocks
		) {
			notify()
		}
	}

	const stopChanges = scenes.onChange((sceneId) => {
		const throttled = statsTimers.get(sceneId)
		if (throttled) {
			throttled.dirty = true
			return
		}
		refreshStats(sceneId)
		const tick = () => {
			const entry = statsTimers.get(sceneId)
			if (!entry?.dirty) {
				statsTimers.delete(sceneId)
				return
			}
			entry.dirty = false
			refreshStats(sceneId)
			entry.timer = setTimeout(tick, STATS_INTERVAL_MS)
		}
		statsTimers.set(sceneId, { timer: setTimeout(tick, STATS_INTERVAL_MS), dirty: false })
	})

	const stopEvents = storage.on((event) => {
		if (event.type === 'scene-stats') {
			const row = rows.get(event.sceneId)
			if (!row) return
			rows.set(event.sceneId, {
				...row,
				words: event.words,
				chars: event.chars,
				blocks: event.blocks,
			})
			// A loaded scene's live figures are recomputed now: a change made within the throttle
			// interval would otherwise stay uncounted if the scene is unloaded before the interval
			// ends, as closing it then stores nothing new and sends no further figures.
			if (scenes.liveStats(event.sceneId)) refreshStats(event.sceneId)
			else live.delete(event.sceneId)
			notify()
		} else if (event.type === 'restarted') {
			meta = event.meta
			notify()
		}
	})

	// ------------------------------------------------------------------ the store

	const store: ProjectStore & { destroy(): void } = {
		meta: () => meta,

		async setMeta(patch) {
			meta = { ...meta, ...patch }
			notify()
			try {
				await storage.setMeta(patch)
			} catch (error) {
				try {
					meta = await storage.getMeta()
					notify()
				} catch {}
				throw error
			}
		},

		node: (id) => rows.get(id),

		children(parentId) {
			build()
			return childIndex.get(parentId) ?? NONE
		},

		trashed() {
			build()
			return trashedList
		},

		manuscript() {
			build()
			return order
		},

		indexOf(sceneId) {
			build()
			return orderIndex.get(sceneId) ?? -1
		},

		stats(sceneId) {
			const current = live.get(sceneId)
			if (current) return current
			const row = rows.get(sceneId)
			return row
				? { words: row.words, chars: row.chars, blocks: row.blocks }
				: { words: 0, chars: 0, blocks: 1 }
		},

		totalWords() {
			if (totalFor !== version) {
				totalFor = version
				total = 0
				for (const id of store.manuscript()) total += store.stats(id).words
			}
			return total
		},

		async createScene(parentId, after, init) {
			checkParent(parentId)
			const doc = init?.doc
			const row = newRow(
				'scene',
				parentId,
				ordAfter(parentId, after),
				init?.title ?? '',
				doc ? statsOf(doc) : { words: 0, chars: 0, blocks: 1 },
			)
			rows.set(row.id, row)
			treeChanged()
			const node: NewNode = doc ? { ...row, state: stateFromDoc(doc) } : { ...row }
			await persist(() => storage.createNodes([node]))
			return row
		},

		async createFolder(parentId, after, title = '') {
			checkParent(parentId)
			const row = newRow('folder', parentId, ordAfter(parentId, after), title, {
				words: 0,
				chars: 0,
				blocks: 0,
			})
			rows.set(row.id, row)
			treeChanged()
			await persist(() => storage.createNodes([{ ...row }]))
			return row
		},

		async update(id, patch: NodePatch) {
			const row = get(id)
			rows.set(id, { ...row, ...patch, updatedAt: Date.now() })
			treeChanged()
			await persist(() => storage.updateNode(id, patch))
		},

		async move(id, parentId, after) {
			const row = get(id)
			checkParent(parentId)
			if (parentId !== null && subtree([id]).some((r) => r.id === parentId)) {
				throw new ProjectError('invalid', 'a folder cannot move into itself or its descendants')
			}
			const ord = ordAfter(parentId, after, id)
			rows.set(id, { ...row, parentId, ord, updatedAt: Date.now() })
			treeChanged()
			await persist(() => storage.moveNode(id, parentId, ord))
		},

		async trash(id) {
			const row = get(id)
			rows.set(id, { ...row, trashedAt: Date.now() })
			treeChanged()
			undo.clear(scenesIn(subtree([id])))
			await persist(() => storage.trashNode(id))
		},

		async restore(id) {
			const row = get(id)
			rows.set(id, { ...row, trashedAt: null })
			treeChanged()
			await persist(() => storage.restoreNode(id))
		},

		async purge(ids) {
			const gone = subtree(ids)
			for (const row of gone) rows.delete(row.id)
			treeChanged()
			const sceneIds = scenesIn(gone)
			undo.clear(sceneIds)
			scenes.drop(sceneIds)
			for (const id of sceneIds) live.delete(id)
			await persist(() => storage.purgeNodes(ids))
		},

		async importNodes(nodes, options) {
			for (const { state: _state, ...row } of nodes) rows.set(row.id, row)
			treeChanged()
			await persist(() => storage.createNodes(nodes, options))
		},

		async splitScene(at: Position) {
			const row = get(at.sceneId)
			if (row.kind !== 'scene') throw new ProjectError('invalid', 'only a scene can be split')
			const scene = await scenes.acquire(at.sceneId)
			try {
				const doc = docFromYdoc(scene.ydoc, profile)
				const cut = splitPoint(doc, at.offset)
				const tail = filled(doc.cut(cut))
				// The new scene holds the text from the cut onward and is stored before the original
				// loses it: an interruption can duplicate text but never lose it.
				const created = await store.createScene(row.parentId, row.id, {
					title: '',
					doc: tail,
				})
				await scenes.apply(at.sceneId, 'structure', (current) => {
					const tr = new Transform(current)
					// Text changed after the cut while the new scene was stored: keep it (duplicated).
					if (cut > current.content.size || !filled(current.cut(cut)).eq(tail)) return tr
					return tr.replaceWith(0, current.content.size, filled(current.cut(0, cut)).content)
				})
				undo.clear([at.sceneId, created.id])
				return created.id
			} finally {
				scenes.release(at.sceneId)
			}
		},

		async mergeWithPrevious(sceneId) {
			const index = store.indexOf(sceneId)
			const previous = index > 0 ? store.manuscript()[index - 1] : undefined
			if (previous === undefined) {
				throw new ProjectError('invalid', 'the scene has no previous scene to merge with')
			}
			for (const id of [previous, sceneId]) {
				try {
					await storage.createSnapshot(id, 'pre-merge')
				} catch (error) {
					if (errorCode(error) !== 'not-implemented') throw error
				}
			}
			const scene = await scenes.acquire(sceneId)
			try {
				const moving = docFromYdoc(scene.ydoc, profile)
				await scenes.apply(previous, 'structure', (target) => {
					const tr = new Transform(target)
					if (isEmptyDoc(moving)) return tr
					if (isEmptyDoc(target)) return tr.replaceWith(0, target.content.size, moving.content)
					return tr.insert(target.content.size, moving.content)
				})
				await storage.flush()
				// Emptied only if nothing changed it meanwhile (text typed during the flush): an
				// interruption may duplicate text but never loses it.
				let unchanged = false
				await scenes.apply(sceneId, 'structure', (current) => {
					const tr = new Transform(current)
					unchanged = current.eq(moving)
					return unchanged ? tr.replaceWith(0, current.content.size, emptyDoc().content) : tr
				})
				if (!unchanged) {
					undo.clear([previous, sceneId])
					throw new SceneChangedError()
				}
			} finally {
				scenes.release(sceneId)
			}
			await store.trash(sceneId)
			undo.clear([previous, sceneId])
		},

		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},

		version: () => version,

		destroy() {
			stopChanges()
			stopEvents()
			for (const { timer } of statsTimers.values()) clearTimeout(timer)
			statsTimers.clear()
			listeners.clear()
		},
	}
	return store
}
