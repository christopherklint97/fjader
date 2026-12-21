// Builds the four stores over an open storage client (architecture.md section 7) and ties them to
// the page lifecycle: the page being hidden, a reload, and closing the project all flush storage.
import type { FormatProfile } from '../model/profile'
import { prose } from '../model/prose'
import type { ProjectMeta } from '../model/types'
import type { StorageClient } from '../storage/protocol'
import { createNavigator } from './navigator'
import { createSceneStore } from './scenes'
import { createProjectStore } from './store'
import type { Project, ProjectStore } from './types'
import { createUndoCoordinator } from './undo'

export interface LifecycleHooks {
	onHidden(fn: () => Promise<void>): () => void
	beforeReload(fn: () => Promise<void>): () => void
}

export interface CreateProjectOptions {
	profile?: FormatProfile
	/** Where the flushes register. The app passes platform/lifecycle.ts; tests pass their own. */
	lifecycle?: LifecycleHooks
}

/** The profile a project names. Phase 1 has one. */
export function profileFor(_meta: ProjectMeta): FormatProfile {
	return prose
}

/** The stores of a project that is already open in storage. */
export async function createProject(
	storage: StorageClient,
	meta: ProjectMeta,
	options: CreateProjectOptions = {},
): Promise<Project> {
	const profile = options.profile ?? profileFor(meta)
	const rows = await storage.loadTree()
	let store: ProjectStore | null = null
	const undo = createUndoCoordinator({
		textOf: (sceneId) => scenes.textOf(sceneId),
		orderOf: (sceneId) => store?.indexOf(sceneId) ?? -1,
	})
	const scenes = createSceneStore({ storage, profile, undo })
	const projectStore = createProjectStore({ storage, profile, scenes, undo, meta, rows })
	store = projectStore
	const navigator = createNavigator({
		initial: meta.lastPosition,
		save: (pos) => projectStore.setMeta({ lastPosition: pos }),
	})

	const flushAll = async () => {
		await Promise.all([navigator.flush().catch(() => {}), storage.flush()])
	}
	const unregister = [
		options.lifecycle?.onHidden(flushAll),
		options.lifecycle?.beforeReload(flushAll),
	]

	let closing: Promise<void> | null = null
	return {
		storage,
		profile,
		store: projectStore,
		scenes,
		undo,
		navigator,
		close() {
			closing ??= (async () => {
				for (const stop of unregister) stop?.()
				await navigator.flush().catch(() => {})
				navigator.destroy()
				projectStore.destroy()
				scenes.destroy()
				await storage.flush().catch(() => {})
				// close() also compacts, checkpoints and releases the lock (section 6.3).
				await storage.close()
			})()
			return closing
		},
	}
}
