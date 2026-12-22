// Which rows of a long tree are drawn (docs/specs/06-tree-structure.md: a virtual list, since
// opening the fixture's tree with every row in the DOM is over its budget). Rows have one height,
// `--tree-row`, so the rows left out are spacers of that many rows and the list scrolls the same.

/** Trees up to this many rows are drawn whole. */
export const VIRTUAL_FROM = 100
/** Rows drawn beyond each end of what the list shows. */
export const OVERSCAN = 10

/** A row to draw, by index, or a gap standing for `rows` rows that are not drawn. */
export type Slice = { index: number } | { gap: number; after: number }

/** The rows to draw of `count`: those from `first` to `last` and the pinned ones (the focused,
 * current, edited or dragged row must stay in the DOM), with a gap for each run left out. */
export function slices(
	count: number,
	first: number,
	last: number,
	pinned: readonly number[],
): Slice[] {
	const drawn = new Set<number>()
	if (count <= VIRTUAL_FROM) for (let i = 0; i < count; i++) drawn.add(i)
	else {
		for (let i = Math.max(0, first); i <= Math.min(count - 1, last); i++) drawn.add(i)
		for (const i of pinned) if (i >= 0 && i < count) drawn.add(i)
	}
	const result: Slice[] = []
	let next = 0
	for (const index of [...drawn].sort((a, b) => a - b)) {
		if (index > next) result.push({ gap: index - next, after: next })
		result.push({ index })
		next = index + 1
	}
	if (count > next) result.push({ gap: count - next, after: next })
	return result
}
