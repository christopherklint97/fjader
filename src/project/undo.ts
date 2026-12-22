// One undo history for the project over one Y.UndoManager per scene (architecture.md section 8.5).
// The coordinator keeps a stack of entries, each the list of scenes whose managers recorded one
// step for it (a scene appears once per step), and replays them on its managers.
import type * as Y from 'yjs'
import type { Position, SceneId } from '../model/types'
import type { UndoCoordinator } from './types'

interface Entry {
	scenes: SceneId[]
}

export interface UndoDeps {
	/** The plain text of a loaded scene, or null when it is not in memory. */
	textOf(sceneId: SceneId): string | null
	/** The scene's place in manuscript order, -1 when it is not in it. */
	orderOf(sceneId: SceneId): number
	/** Runs fn with the updates it makes stored together (SceneStore.together), so that an undo
	 * or redo across scenes is stored whole. */
	together?<T>(fn: () => Promise<T>): Promise<T>
}

interface Attached {
	manager: Y.UndoManager
	detach(): void
}

/** The undo coordinator plus what the SceneStore needs to tell it. */
export interface ProjectUndo extends UndoCoordinator {
	/** A scene was loaded: listen to its manager. */
	attach(sceneId: SceneId, manager: Y.UndoManager): void
	/** A scene is being destroyed: stop listening. */
	detach(sceneId: SceneId): void
	/** True while an entry or the open group names the scene, or its manager has steps. */
	hasHistory(sceneId: SceneId): boolean
}

function commonPrefix(a: string, b: string): number {
	const length = Math.min(a.length, b.length)
	let i = 0
	while (i < length && a.charCodeAt(i) === b.charCodeAt(i)) i++
	return i
}

export function createUndoCoordinator(deps: UndoDeps): ProjectUndo {
	const managers = new Map<SceneId, Attached>()
	let undoStack: Entry[] = []
	let redoStack: Entry[] = []
	let openGroup: Entry | null = null
	/** Groups running now. Overlapping groups (nested, or started while one runs) share one
	 * entry, pushed when the last of them ends. */
	let groupDepth = 0
	/** Resolves when no group is open; undo and redo wait for it. */
	let groupsDone: Promise<void> = Promise.resolve()
	let endGroups: () => void = () => {}
	/** True while the coordinator itself undoes or redoes: those steps are not new entries. */
	let busy = false
	const listeners = new Set<() => void>()

	const notify = () => {
		for (const listener of [...listeners]) listener()
	}

	const stopCapturing = (except?: SceneId) => {
		for (const [id, { manager }] of managers) if (id !== except) manager.stopCapturing()
	}

	const clearRedo = () => {
		if (redoStack.length === 0) return
		redoStack = []
		for (const { manager } of managers.values()) manager.clear(false, true)
	}

	const onStep = (sceneId: SceneId, added: boolean) => {
		if (busy) return
		// A step undone or redone by anything but the coordinator itself (for example the
		// binding's own undo command) is not a new change; it would push a wrong entry.
		clearRedo()
		if (added) {
			// Keeping scenes apart: a later change in another scene starts a step of its own.
			stopCapturing(sceneId)
			if (openGroup) openGroup.scenes.push(sceneId)
			else undoStack.push({ scenes: [sceneId] })
		}
		notify()
	}

	/** The first place, in manuscript order, where the entry's scenes changed. */
	const placeOf = (entry: Entry, before: Map<SceneId, string | null>): Position | null => {
		const scenes = [...new Set(entry.scenes)].sort((a, b) => {
			const ia = deps.orderOf(a)
			const ib = deps.orderOf(b)
			return (ia < 0 ? Number.MAX_SAFE_INTEGER : ia) - (ib < 0 ? Number.MAX_SAFE_INTEGER : ib)
		})
		for (const sceneId of scenes) {
			const old = before.get(sceneId) ?? null
			const now = deps.textOf(sceneId)
			if (old !== null && now !== null && old !== now) {
				return { sceneId, offset: commonPrefix(old, now) }
			}
		}
		const first = scenes[0]
		return first === undefined ? null : { sceneId: first, offset: 0 }
	}

	const replay = (entry: Entry, direction: 'undo' | 'redo'): Position | null => {
		const before = new Map<SceneId, string | null>()
		for (const id of entry.scenes) before.set(id, deps.textOf(id))
		const order = direction === 'undo' ? [...entry.scenes].reverse() : entry.scenes
		busy = true
		try {
			for (const id of order) {
				const manager = managers.get(id)?.manager
				if (direction === 'undo') manager?.undo()
				else manager?.redo()
			}
		} finally {
			busy = false
		}
		// The next change starts a new step wherever it is made.
		stopCapturing()
		return placeOf(entry, before)
	}

	return {
		async undo() {
			// A group still running would be split by an undo in its middle.
			await groupsDone
			const entry = undoStack.pop()
			if (!entry) return null
			const place = deps.together
				? await deps.together(async () => replay(entry, 'undo'))
				: replay(entry, 'undo')
			redoStack.push(entry)
			notify()
			return place
		},

		async redo() {
			await groupsDone
			const entry = redoStack.pop()
			if (!entry) return null
			const place = deps.together
				? await deps.together(async () => replay(entry, 'redo'))
				: replay(entry, 'redo')
			undoStack.push(entry)
			notify()
			return place
		},

		canUndo: () => undoStack.length > 0,
		canRedo: () => redoStack.length > 0,

		async group<T>(fn: () => Promise<T>): Promise<T> {
			if (groupDepth === 0) {
				stopCapturing()
				openGroup = { scenes: [] }
				groupsDone = new Promise((resolve) => {
					endGroups = resolve
				})
			}
			groupDepth++
			try {
				return await fn()
			} finally {
				groupDepth--
				if (groupDepth === 0) {
					stopCapturing()
					const group = openGroup
					openGroup = null
					if (group && group.scenes.length > 0) {
						undoStack.push(group)
						notify()
					}
					endGroups()
				}
			}
		},

		clear(sceneIds) {
			const cleared = new Set(sceneIds)
			const entries = [...undoStack, ...redoStack, ...(openGroup ? [openGroup] : [])]
			let grew = true
			while (grew) {
				grew = false
				for (const entry of entries) {
					if (!entry.scenes.some((id) => cleared.has(id))) continue
					for (const id of entry.scenes) {
						if (!cleared.has(id)) {
							cleared.add(id)
							grew = true
						}
					}
				}
			}
			const keep = (entry: Entry) => !entry.scenes.some((id) => cleared.has(id))
			undoStack = undoStack.filter(keep)
			redoStack = redoStack.filter(keep)
			if (openGroup) openGroup.scenes = openGroup.scenes.filter((id) => !cleared.has(id))
			for (const id of cleared) {
				const manager = managers.get(id)?.manager
				manager?.clear()
				manager?.stopCapturing()
			}
			notify()
		},

		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},

		attach(sceneId, manager) {
			managers.get(sceneId)?.detach()
			// Only steps the writer's changes add to the undo stack count; the manager's own
			// undo and redo add to its other stack with itself as the origin.
			const own = (event: { type: 'undo' | 'redo'; origin: unknown }) =>
				event.type === 'undo' && event.origin !== manager
			const added = (event: { type: 'undo' | 'redo'; origin: unknown }) => {
				if (own(event)) onStep(sceneId, true)
			}
			const updated = (event: { type: 'undo' | 'redo'; origin: unknown }) => {
				if (own(event)) onStep(sceneId, false)
			}
			manager.on('stack-item-added', added)
			manager.on('stack-item-updated', updated)
			managers.set(sceneId, {
				manager,
				detach: () => {
					manager.off('stack-item-added', added)
					manager.off('stack-item-updated', updated)
				},
			})
		},

		detach(sceneId) {
			managers.get(sceneId)?.detach()
			managers.delete(sceneId)
		},

		hasHistory(sceneId) {
			const manager = managers.get(sceneId)?.manager
			if (manager && (manager.canUndo() || manager.canRedo())) return true
			const names = (entry: Entry) => entry.scenes.includes(sceneId)
			return (
				undoStack.some(names) || redoStack.some(names) || (openGroup ? names(openGroup) : false)
			)
		},
	}
}
