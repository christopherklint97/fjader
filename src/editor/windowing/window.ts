// Which scenes are mounted (architecture.md section 8.1). Pure functions over slot offsets, so
// that the rules can be tested without a browser; the pane reads the offsets and applies the plan.
//
// - Scenes within MARGIN_SCREENS viewport heights above and below the viewport are mounted.
//   Scenes intersecting the viewport are mounted at once (inside the scroll event); the others
//   one per animation frame, nearest first.
// - Scenes outside that window are unmounted, unless pinned (caret, focus, composition, the ends
//   of a cross-scene selection).
// - Stored bytes are prefetched for scenes within PREFETCH_SCREENS viewport heights.

export const MARGIN_SCREENS = 2
export const PREFETCH_SCREENS = 6

/** An inclusive range of slot indices; empty when last < first. */
export interface Span {
	first: number
	last: number
}

export interface Plan {
	/** Slots intersecting the viewport. */
	visible: Span
	/** Slots to keep mounted. */
	window: Span
	/** Slots whose stored bytes should be in memory. */
	prefetch: Span
}

export const EMPTY: Span = { first: 0, last: -1 }

/** The index of the last slot whose top is at or above y, or 0. `topOf` must not decrease. */
export function slotAt(count: number, topOf: (i: number) => number, y: number): number {
	let lo = 0
	let hi = count - 1
	if (hi < 0) return -1
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1
		if (topOf(mid) <= y) lo = mid
		else hi = mid - 1
	}
	return lo
}

type Edge = (i: number) => number

/** The slots intersecting from..to. A slot that ends above `from`, in the gap before the next
 * slot (where a folder heading sits), is left out. */
function spanAround(count: number, topOf: Edge, bottomOf: Edge, from: number, to: number): Span {
	let first = slotAt(count, topOf, from)
	const last = slotAt(count, topOf, Math.max(from, to))
	if (first < last && bottomOf(first) <= from) first++
	return { first, last }
}

/** The plan for a viewport from scrollTop to scrollTop + viewport (scroll coordinates). */
export function planWindow(
	count: number,
	topOf: Edge,
	bottomOf: Edge,
	scrollTop: number,
	viewport: number,
): Plan {
	if (count === 0) return { visible: EMPTY, window: EMPTY, prefetch: EMPTY }
	const bottom = scrollTop + Math.max(1, viewport) - 1
	return {
		visible: spanAround(count, topOf, bottomOf, scrollTop, bottom),
		window: spanAround(
			count,
			topOf,
			bottomOf,
			scrollTop - MARGIN_SCREENS * viewport,
			bottom + MARGIN_SCREENS * viewport,
		),
		prefetch: spanAround(
			count,
			topOf,
			bottomOf,
			scrollTop - PREFETCH_SCREENS * viewport,
			bottom + PREFETCH_SCREENS * viewport,
		),
	}
}

export const inSpan = (span: Span, i: number) => i >= span.first && i <= span.last

/** The slots of the window that are not mounted, nearest to the viewport first: the visible ones
 * in order, then alternately below and above. */
export function missing(plan: Plan, isMounted: (i: number) => boolean): number[] {
	const out: number[] = []
	const { visible, window } = plan
	if (visible.last < visible.first) return out
	for (let i = visible.first; i <= visible.last; i++) if (!isMounted(i)) out.push(i)
	const reach = Math.max(window.last - visible.last, visible.first - window.first)
	for (let d = 1; d <= reach; d++) {
		const below = visible.last + d
		const above = visible.first - d
		if (below <= window.last && !isMounted(below)) out.push(below)
		if (above >= window.first && !isMounted(above)) out.push(above)
	}
	return out
}

/** The mounted slots to unmount: outside the window and not pinned. */
export function outside(plan: Plan, mounted: Iterable<number>, pinned: (i: number) => boolean) {
	const out: number[] = []
	for (const i of mounted) if (!inSpan(plan.window, i) && !pinned(i)) out.push(i)
	return out
}
