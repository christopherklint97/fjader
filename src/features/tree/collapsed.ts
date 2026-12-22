// Which folders are collapsed, per project on this device (docs/specs/06-tree-structure.md):
// localStorage key `fjader.tree.<projectId>` holds their ids.
import type { NodeId, ProjectId } from '../../model/types'

const key = (projectId: ProjectId) => `fjader.tree.${projectId}`

/** The stored collapsed folders, or null when none are stored (a tree opened for the first time). */
export function loadCollapsed(projectId: ProjectId): Set<NodeId> | null {
	try {
		const text = localStorage.getItem(key(projectId))
		if (text === null) return null
		const value: unknown = JSON.parse(text)
		return Array.isArray(value) ? new Set(value.filter((v) => typeof v === 'string')) : null
	} catch {
		return null
	}
}

export function saveCollapsed(projectId: ProjectId, collapsed: ReadonlySet<NodeId>): void {
	try {
		localStorage.setItem(key(projectId), JSON.stringify([...collapsed]))
	} catch {
		// Storage is full or blocked: the tree opens collapsed next time.
	}
}
