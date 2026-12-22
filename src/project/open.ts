// Opens a project: a storage client, the project opened (or created) in it, and the four stores
// over it (createProject). The app's flushes register with platform/lifecycle.ts.
import type { NewProject, ProjectId } from '../model/types'
import { beforeReload, onHidden } from '../platform/lifecycle'
import { createStorageClient } from '../storage/client'
import type { StorageClient } from '../storage/protocol'
import { type CreateProjectOptions, createProject } from './project'
import { ProjectError } from './store'
import type { Project } from './types'

export interface OpenProjectOptions extends CreateProjectOptions {
	/** The client to open the project in. Default: a new storage worker client. */
	storage?: StorageClient
	/** Called when another tab or window holds the project and this one waits for it. */
	onLockWaiting?: () => void
	/** Aborting stops the open (or the wait for the lock), closes the client and rejects. */
	signal?: AbortSignal
}

const appLifecycle = { onHidden, beforeReload }

/** Marked each time a project is open with its tree in memory; the budget test reads it
 * (docs/specs/04-project-state.md, "Performance budgets"). */
export const PROJECT_OPEN_MARK = 'fjader:project-open'

function aborted(): ProjectError {
	return new ProjectError('io', 'the open was abandoned')
}

export async function openProject(
	id: ProjectId,
	create?: NewProject,
	options: OpenProjectOptions = {},
): Promise<Project> {
	const { signal } = options
	if (signal?.aborted) throw aborted()
	const storage = options.storage ?? createStorageClient()
	const stopListening = storage.on((e) => {
		if (e.type === 'lock-waiting') options.onLockWaiting?.()
	})
	let onAbort = () => {}
	const abandoned = new Promise<never>((_, reject) => {
		onAbort = () => reject(aborted())
		signal?.addEventListener('abort', onAbort, { once: true })
	})
	// The rejection is read by the race below; this keeps an unread one from being reported.
	abandoned.catch(() => {})
	try {
		let meta: Awaited<ReturnType<StorageClient['open']>>
		try {
			meta = await Promise.race([storage.open({ projectId: id, create }), abandoned])
		} catch (error) {
			await storage.close().catch(() => {})
			throw error
		}
		const building = createProject(storage, meta, {
			profile: options.profile,
			lifecycle: options.lifecycle ?? appLifecycle,
		})
		try {
			const project = await Promise.race([building, abandoned])
			performance.mark(PROJECT_OPEN_MARK)
			return project
		} catch (error) {
			// Abandoned while the tree loads: close the project once it exists, before rejecting,
			// so that whoever waits for this open finds the project closed.
			await building
				.then(
					(project) => project.close(),
					() => storage.close(),
				)
				.catch(() => {})
			throw error
		}
	} finally {
		stopListening()
		signal?.removeEventListener('abort', onAbort)
	}
}
