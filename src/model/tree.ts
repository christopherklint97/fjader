// Pure functions over the project tree (architecture.md section 4.2).
import { compareKeys } from './order'
import type { NodeId, NodeRow, SceneId } from './types'

function byOrd(a: NodeRow, b: NodeRow): number {
	return compareKeys(a.ord, b.ord) || compareKeys(a.id, b.id)
}

/** The live (not trashed) children of a parent, sorted by ord. */
export function childrenOf(rows: Iterable<NodeRow>, parentId: NodeId | null): NodeRow[] {
	const children: NodeRow[] = []
	for (const row of rows) {
		if (row.parentId === parentId && row.trashedAt === null) children.push(row)
	}
	return children.sort(byOrd)
}

/** The live scenes in depth-first tree order. Trashed nodes and everything below them are left
 * out, and so are nodes whose parent does not exist. */
export function manuscriptOrder(rows: Iterable<NodeRow>): SceneId[] {
	const children = new Map<NodeId | null, NodeRow[]>()
	for (const row of rows) {
		if (row.trashedAt !== null) continue
		const list = children.get(row.parentId)
		if (list) list.push(row)
		else children.set(row.parentId, [row])
	}
	for (const list of children.values()) list.sort(byOrd)

	const order: SceneId[] = []
	const visited = new Set<NodeId>()
	const visit = (parentId: NodeId | null) => {
		for (const row of children.get(parentId) ?? []) {
			if (visited.has(row.id)) continue // a cycle in damaged data
			visited.add(row.id)
			if (row.kind === 'scene') order.push(row.id)
			else visit(row.id)
		}
	}
	visit(null)
	return order
}

/** The node and its ancestors, top-level ancestor first and the node itself last. Empty when
 * the node does not exist. */
export function pathOf(rows: ReadonlyMap<NodeId, NodeRow>, id: NodeId): NodeRow[] {
	const path: NodeRow[] = []
	const seen = new Set<NodeId>()
	let row = rows.get(id)
	while (row && !seen.has(row.id)) {
		seen.add(row.id)
		path.push(row)
		row = row.parentId === null ? undefined : rows.get(row.parentId)
	}
	return path.reverse()
}

/** True when the folder directly contains a live scene. */
export function isChapter(rows: Iterable<NodeRow>, folderId: NodeId): boolean {
	for (const row of rows) {
		if (row.parentId === folderId && row.kind === 'scene' && row.trashedAt === null) return true
	}
	return false
}

/** True when the node or one of its ancestors is trashed. */
export function isInTrash(rows: ReadonlyMap<NodeId, NodeRow>, id: NodeId): boolean {
	return pathOf(rows, id).some((row) => row.trashedAt !== null)
}
