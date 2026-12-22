// Quick open's matching (docs/specs/10-navigation.md): a title matches when the typed letters
// appear in it in order, ignoring case. Ranked: the title starts with the text, then a word of
// the title starts with it, then letters in order. Ties keep the order of the input (manuscript
// order).
import type { NodeId } from '../../model/types'

const WORD_CHAR = /[\p{L}\p{N}]/u

/** 0 for a title that starts with the query, 1 for a word that does, 2 for letters in order,
 * -1 for no match. Both arguments are already lower case. */
function tier(title: string, query: string): number {
	if (title.startsWith(query)) return 0
	for (let at = title.indexOf(query, 1); at !== -1; at = title.indexOf(query, at + 1)) {
		if (!WORD_CHAR.test(title.charAt(at - 1))) return 1
	}
	let from = 0
	for (const letter of query) {
		const at = title.indexOf(letter, from)
		if (at === -1) return -1
		from = at + letter.length
	}
	return 2
}

/** The ids of the items that match the query, best first. An empty query matches every item. */
export function rank(query: string, items: { id: NodeId; title: string }[]): NodeId[] {
	const q = query.toLowerCase()
	if (q === '') return items.map((item) => item.id)
	const buckets: NodeId[][] = [[], [], []]
	for (const item of items) {
		const found = tier(item.title.toLowerCase(), q)
		if (found !== -1) buckets[found]?.push(item.id)
	}
	return buckets.flat()
}
