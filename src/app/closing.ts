// Projects this page is still closing. Leaving a project closes it in the background; the library
// and the next open wait for that, so that they never find the project locked by this very page.
//
// A close that cannot save every change (saving has stopped) leaves the project open: it is kept
// here, the library shows it with a download of its text, and opening it again takes it back.
// Only the writer's "Discard changes" closes it without saving.
import type { ProjectId } from '../model/types'
import type { Project } from '../project'

const closing = new Set<Promise<unknown>>()
const kept = new Map<ProjectId, Project>()
const keptListeners = new Set<() => void>()
let keptList: readonly Project[] = []

function keptChanged(): void {
	keptList = [...kept.values()]
	for (const listener of [...keptListeners]) listener()
}

export function trackClose(promise: Promise<unknown>): void {
	closing.add(promise)
	void promise.finally(() => closing.delete(promise)).catch(() => {})
}

/** Closes a project the writer has left. If it cannot save everything, it stays open (kept).
 * Resolves when it is closed or kept. */
export function closeProject(project: Project): Promise<void> {
	const done = project.close().catch(() => {
		kept.set(project.store.meta().projectId, project)
		keptChanged()
	})
	trackClose(done)
	return done
}

/** Resolves once every project this page was closing is closed, kept, or failed to close. */
export async function projectsClosed(): Promise<void> {
	await Promise.allSettled([...closing])
}

/** Projects left open because their changes could not be saved. */
export function keptProjects(): readonly Project[] {
	return keptList
}

export function subscribeKept(listener: () => void): () => void {
	keptListeners.add(listener)
	return () => {
		keptListeners.delete(listener)
	}
}

/** Takes a kept project back, to show it again. */
export function takeKept(id: ProjectId): Project | null {
	const project = kept.get(id) ?? null
	if (project) {
		kept.delete(id)
		keptChanged()
	}
	return project
}

/** Closes a kept project without saving what it holds. */
export function discardKept(id: ProjectId): Promise<void> {
	const project = takeKept(id)
	if (!project) return Promise.resolve()
	const done = project.close({ discard: true })
	trackClose(done)
	return done
}
