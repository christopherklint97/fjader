// Builds the four stores over an open storage client (architecture.md section 7) and ties them to
// the page lifecycle: the page being hidden, a reload, and closing the project all flush storage.
import type { FormatProfile } from '../model/profile'
import { prose } from '../model/prose'
import type { ProjectMeta } from '../model/types'
import type { StorageClient } from '../storage/protocol'
import { createNavigator } from './navigator'
import { createSceneStore } from './scenes'
import { createProjectStore, ProjectError } from './store'
import type { Project, ProjectStore } from './types'
import { createUndoCoordinator } from './undo'

/** How many flushes close() tries before it reports changes it could not save. */
export const CLOSE_ATTEMPTS = 5
const CLOSE_RETRY_MS = 200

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
		together: (fn) => scenes.together(fn),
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

	/** Flushes until no update is held. A restart during a flush rejects it; the SceneStore,
	 * still listening, re-sends what it holds on `restarted`, and the next flush stores it. */
	const settle = async (): Promise<boolean> => {
		for (let attempt = 1; attempt <= CLOSE_ATTEMPTS; attempt++) {
			// close({ discard: true }) came meanwhile.
			if (closed) return true
			try {
				await storage.flush()
			} catch {
				// Tried again below.
			}
			if (scenes.heldCount() === 0) return true
			if (scenes.saveProblem()?.kind === 'stopped') return false
			await new Promise((resolve) => setTimeout(resolve, CLOSE_RETRY_MS * attempt))
		}
		return scenes.heldCount() === 0
	}
	let closing: Promise<void> | null = null
	let closed = false
	const shutDown = async () => {
		if (closed) return
		closed = true
		for (const stop of unregister) stop?.()
		navigator.destroy()
		projectStore.destroy()
		scenes.destroy()
		// close() also compacts, checkpoints and releases the lock (section 6.3).
		await storage.close()
	}
	return {
		storage,
		profile,
		store: projectStore,
		scenes,
		undo,
		navigator,
		close(options) {
			if (closed) return closing ?? Promise.resolve()
			if (options?.discard) {
				closing = shutDown()
				return closing
			}
			closing ??= (async () => {
				await navigator.flush().catch(() => {})
				if (!(await settle())) {
					// Nothing is closed: the project stays open, its stores and the "not being
					// saved" notice with them, until the writer has the text or discards it.
					closing = null
					throw new ProjectError('io', 'some changes could not be saved')
				}
				await shutDown()
			})()
			return closing
		},
	}
}
