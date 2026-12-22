// The tree's rules without a DOM: what is visible, where a drop or a keyboard move puts a node,
// and the numbers shown beside each row. Drags and keyboard moves share `placementFor`, so that
// the same move gives the same result either way (docs/specs/06-tree-structure.md, criterion 2).
import type { NodeId, NodeRow } from '../../model/types'

/** The part of ProjectStore the tree reads. */
export interface TreeView {
	node(id: NodeId): NodeRow | undefined
	children(parentId: NodeId | null): readonly NodeRow[]
}

/** Where a node goes: inside `parentId`, directly after `after` (null: first). */
export interface Placement {
	parentId: NodeId | null
	after: NodeId | null
}

/** Where a node is dropped relative to a row: above it, below it, into a folder at its end, or
 * into a folder at its start (below an open folder's own row). */
export type DropZone = 'before' | 'after' | 'into' | 'start'

export type KeyMove = 'up' | 'down' | 'in' | 'out'

/** True when `id` is `ancestorId` or lies below it. */
export function isWithin(tree: TreeView, id: NodeId, ancestorId: NodeId): boolean {
	const seen = new Set<NodeId>()
	let row = tree.node(id)
	while (row && !seen.has(row.id)) {
		if (row.id === ancestorId) return true
		seen.add(row.id)
		row = row.parentId === null ? undefined : tree.node(row.parentId)
	}
	return false
}

/** The placement for dropping `moving` on `target` in `zone`, or null where it cannot go: onto
 * itself or into its own subtree, or into a scene. */
export function placementFor(
	tree: TreeView,
	moving: NodeId,
	target: NodeId,
	zone: DropZone,
): Placement | null {
	const row = tree.node(target)
	if (!row || !tree.node(moving)) return null
	if (isWithin(tree, target, moving)) return null
	if (zone === 'into' || zone === 'start') {
		if (row.kind !== 'folder') return null
		if (zone === 'start') return { parentId: row.id, after: null }
		const last = tree
			.children(row.id)
			.filter((c) => c.id !== moving)
			.at(-1)
		return { parentId: row.id, after: last?.id ?? null }
	}
	if (zone === 'after') return { parentId: row.parentId, after: row.id }
	const siblings = tree.children(row.parentId).filter((c) => c.id !== moving)
	const index = siblings.findIndex((c) => c.id === target)
	return { parentId: row.parentId, after: index > 0 ? (siblings[index - 1]?.id ?? null) : null }
}

/** The zone of a drop at a vertical fraction (0 top, 1 bottom) of a row. A scene splits in
 * halves; a folder has edges of a quarter and an inside; below an open folder's row is its start. */
export function zoneAt(
	kind: NodeRow['kind'],
	fraction: number,
	openWithChildren: boolean,
): DropZone {
	if (kind === 'scene') return fraction < 0.5 ? 'before' : 'after'
	if (fraction < 0.25) return 'before'
	if (fraction > 0.75) return openWithChildren ? 'start' : 'after'
	return 'into'
}

/** True when the placement leaves the node where it is. */
export function isNoop(tree: TreeView, moving: NodeId, to: Placement): boolean {
	const row = tree.node(moving)
	if (!row || row.parentId !== to.parentId) return false
	const siblings = tree.children(row.parentId)
	const index = siblings.findIndex((c) => c.id === moving)
	const before = index > 0 ? (siblings[index - 1]?.id ?? null) : null
	return before === to.after
}

/** The placement of a keyboard move (Alt+Up, Down, Right, Left), or null when the node cannot
 * move that way. */
export function planKeyMove(tree: TreeView, id: NodeId, move: KeyMove): Placement | null {
	const row = tree.node(id)
	if (!row) return null
	const siblings = tree.children(row.parentId)
	const index = siblings.findIndex((c) => c.id === id)
	if (index < 0) return null
	const above = index > 0 ? siblings[index - 1] : undefined
	const below = siblings[index + 1]
	switch (move) {
		case 'up':
			return above ? placementFor(tree, id, above.id, 'before') : null
		case 'down':
			return below ? placementFor(tree, id, below.id, 'after') : null
		case 'in':
			return above?.kind === 'folder' ? placementFor(tree, id, above.id, 'into') : null
		case 'out':
			return row.parentId === null ? null : placementFor(tree, id, row.parentId, 'after')
	}
}

/** A row of the flattened, visible tree. */
export interface FlatRow {
	node: NodeRow
	level: number
	position: number
	size: number
	hasChildren: boolean
	expanded: boolean
}

/** The visible rows in order: a folder's children follow it unless it is collapsed. */
export function flatten(tree: TreeView, collapsed: ReadonlySet<NodeId>): FlatRow[] {
	const rows: FlatRow[] = []
	const visit = (parentId: NodeId | null, level: number) => {
		const siblings = tree.children(parentId)
		siblings.forEach((node, i) => {
			const hasChildren = node.kind === 'folder' && tree.children(node.id).length > 0
			const expanded = node.kind === 'folder' && !collapsed.has(node.id)
			rows.push({ node, level, position: i + 1, size: siblings.length, hasChildren, expanded })
			if (expanded && hasChildren) visit(node.id, level + 1)
		})
	}
	visit(null, 1)
	return rows
}

/** The word count of every node: a scene's own, a folder's the sum of what is below it. */
export function wordCounts(
	tree: TreeView,
	wordsOf: (sceneId: NodeId) => number,
): Map<NodeId, number> {
	const counts = new Map<NodeId, number>()
	const visit = (parentId: NodeId | null): number => {
		let total = 0
		for (const node of tree.children(parentId)) {
			const words = node.kind === 'scene' ? wordsOf(node.id) : visit(node.id)
			counts.set(node.id, words)
			total += words
		}
		return total
	}
	visit(null)
	return counts
}

/** The folders that hold a node, nearest first. */
export function ancestorsOf(tree: TreeView, id: NodeId): NodeId[] {
	const ids: NodeId[] = []
	const seen = new Set<NodeId>()
	let row = tree.node(id)
	while (row?.parentId != null && !seen.has(row.parentId)) {
		seen.add(row.parentId)
		ids.push(row.parentId)
		row = tree.node(row.parentId)
	}
	return ids
}

/** Every folder that is not an ancestor of `keep`: the state of a tree opened for the first
 * time, with only the folder that holds the caret open. */
export function collapsedByDefault(tree: TreeView, keep: NodeId | null): Set<NodeId> {
	const open = new Set(keep ? ancestorsOf(tree, keep) : [])
	const collapsed = new Set<NodeId>()
	const visit = (parentId: NodeId | null) => {
		for (const node of tree.children(parentId)) {
			if (node.kind !== 'folder') continue
			if (!open.has(node.id)) collapsed.add(node.id)
			visit(node.id)
		}
	}
	visit(null)
	return collapsed
}

/** The index of the next title that starts with `letter`, after `from` and wrapping round, or
 * -1. */
export function nextByLetter(titles: readonly string[], from: number, letter: string): number {
	const wanted = letter.toLocaleLowerCase()
	for (let step = 1; step <= titles.length; step++) {
		const i = (from + step) % titles.length
		if ((titles[i] ?? '').toLocaleLowerCase().startsWith(wanted)) return i
	}
	return -1
}

/** Where a node stands among its siblings once moved: the parent and the 1-based position. */
export function positionOf(
	tree: TreeView,
	id: NodeId,
): { parent: NodeRow | null; position: number } | null {
	const row = tree.node(id)
	if (!row) return null
	const index = tree.children(row.parentId).findIndex((c) => c.id === id)
	return {
		parent: row.parentId === null ? null : (tree.node(row.parentId) ?? null),
		position: index + 1,
	}
}

/** Where a new node goes: after a scene, at the end of a folder, or at the end of the top level
 * when nothing is selected. */
export function placementForNew(tree: TreeView, anchor: NodeId | null): Placement {
	const row = anchor === null ? undefined : tree.node(anchor)
	if (!row) return { parentId: null, after: tree.children(null).at(-1)?.id ?? null }
	if (row.kind === 'folder')
		return { parentId: row.id, after: tree.children(row.id).at(-1)?.id ?? null }
	return { parentId: row.parentId, after: row.id }
}

/** The scenes in a node (the node itself, when it is a scene), in manuscript order. */
export function scenesUnder(tree: TreeView, id: NodeId): NodeId[] {
	const row = tree.node(id)
	if (!row) return []
	if (row.kind === 'scene') return [id]
	return tree.children(id).flatMap((child) => scenesUnder(tree, child.id))
}
