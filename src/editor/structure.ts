// The pane's items in manuscript order: a heading for each folder and a slot for each scene
// (architecture.md section 8.1), and the fewest DOM moves that put existing items in a new order.
import { t } from '../i18n'
import type { NodeId, SceneId } from '../model/types'
import type { ProjectStore } from '../project/types'

export type Item =
	| { kind: 'folder'; id: NodeId; title: string; depth: number }
	| { kind: 'scene'; id: SceneId; title: string; label: string; index: number }

/** Walks the tree from the root: folders before their contents, trashed nodes left out. */
export function manuscriptItems(store: ProjectStore): Item[] {
	const items: Item[] = []
	const scenes: { item: Item & { kind: 'scene' }; path: string[] }[] = []
	const walk = (parentId: NodeId | null, path: string[], depth: number) => {
		for (const row of store.children(parentId)) {
			if (row.kind === 'folder') {
				const title = row.title.trim() || t('editor.untitledFolder')
				items.push({ kind: 'folder', id: row.id, title, depth })
				walk(row.id, [...path, title], depth + 1)
			} else {
				const title = row.title.trim() || t('editor.untitledScene')
				const item = { kind: 'scene' as const, id: row.id, title, label: '', index: scenes.length }
				items.push(item)
				scenes.push({ item, path })
			}
		}
	}
	walk(null, [], 0)
	const total = scenes.length
	for (const { item, path } of scenes) {
		const position = t('editor.sceneOf', { n: item.index + 1, total })
		item.label = [...path, item.title, position].join(', ')
	}
	return items
}

/** The ids of `next` whose elements must be moved so that the elements end in `next` order,
 * given they are now in `previous` order: everything outside a longest increasing run of old
 * positions. Ids not in `previous` are new and always inserted. */
export function idsToMove(
	previous: readonly string[],
	next: readonly string[],
	keep: ReadonlySet<string> = new Set(),
): Set<string> {
	const oldIndex = new Map(previous.map((id, i) => [id, i]))
	const all: { id: string; at: number }[] = []
	for (const id of next) {
		const at = oldIndex.get(id)
		if (at !== undefined) all.push({ id, at })
	}
	// Ids in `keep` (a focused or composing scene: moving its element would drop focus or end
	// the composition) stay where they are when they can. Only ids on the same side of each of
	// them in both orders compete for the rest; the longest run then includes every kept id.
	const fixed: number[] = []
	for (let i = 0; i < all.length; i++) {
		const item = all[i] as { id: string; at: number }
		const last = fixed[fixed.length - 1]
		if (keep.has(item.id) && (last === undefined || (all[last] as { at: number }).at < item.at)) {
			fixed.push(i)
		}
	}
	const kept = all.filter((item, i) =>
		fixed.every((f) => {
			const at = (all[f] as { at: number }).at
			return i === f || (i < f && item.at < at) || (i > f && item.at > at)
		}),
	)
	// Longest increasing subsequence of `at`, O(n log n).
	const tails: number[] = [] // index into kept of the smallest tail of each length
	const parent: number[] = new Array(kept.length).fill(-1)
	for (let i = 0; i < kept.length; i++) {
		const at = (kept[i] as { at: number }).at
		let lo = 0
		let hi = tails.length
		while (lo < hi) {
			const mid = (lo + hi) >> 1
			if ((kept[tails[mid] as number] as { at: number }).at < at) lo = mid + 1
			else hi = mid
		}
		if (lo > 0) parent[i] = tails[lo - 1] as number
		tails[lo] = i
	}
	const stay = new Set<string>()
	for (
		let i = tails.length ? (tails[tails.length - 1] as number) : -1;
		i >= 0;
		i = parent[i] as number
	) {
		stay.add((kept[i] as { id: string }).id)
	}
	const move = new Set<string>()
	for (const id of next) if (!stay.has(id)) move.add(id)
	return move
}
