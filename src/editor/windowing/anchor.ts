// Scroll anchoring (architecture.md section 8.2). Everything that keeps the text on screen still
// while heights change lives here.
//
// Phase 1 switches the browser's scroll anchoring off (`overflow-anchor: none` on the scroller,
// see editor.css) and corrects scrollTop itself, in the same task as the change. With
// `?anchor=native` in the URL the browser's own anchoring does it instead; the query parameter is
// removed when the phone check of section 17 is closed.

let native: boolean | undefined

/** Whether `?anchor=native` is in effect. */
export function nativeAnchoring(): boolean {
	if (native === undefined) {
		native =
			typeof location !== 'undefined' &&
			new URLSearchParams(location.search).get('anchor') === 'native'
	}
	return native
}

/** An element on screen and where it was, in px from the scroller's top edge. */
export interface Anchor {
	element: Element
	top: number
	height: number
	/** For a block inside an editor: the editor and the block's index. ProseMirror may redraw the
	 * block (a decoration, a remote edit), so restore looks it up again by index. */
	editor?: Element
	index?: number
}

/** The children of the scroller's content column that intersect the viewport. The column is the
 * scroller's first element child; its children (slots and headings) are in document order. */
/** The index of the first element whose bottom is below y; elements are in document order. */
function firstBelow(elements: HTMLCollection, y: number): number {
	let lo = 0
	let hi = elements.length - 1
	while (lo < hi) {
		const mid = (lo + hi) >> 1
		if ((elements[mid] as Element).getBoundingClientRect().bottom <= y) lo = mid + 1
		else hi = mid
	}
	return lo
}

function visibleItems(scroller: HTMLElement): { items: Element[]; viewTop: number } {
	const view = scroller.getBoundingClientRect()
	const children = scroller.firstElementChild?.children
	if (!children || children.length === 0) return { items: [], viewTop: view.top }
	const lo = firstBelow(children, view.top)
	const items: Element[] = []
	for (let i = lo; i < children.length; i++) {
		const child = children[i] as Element
		if (child.getBoundingClientRect().top >= view.bottom) break
		items.push(child)
	}
	return { items, viewTop: view.top }
}

function at(element: Element, viewTop: number): Anchor {
	const rect = element.getBoundingClientRect()
	return { element, top: rect.top - viewTop, height: rect.height }
}

/** Puts anchor.element back where it was. When the element was cut by the top edge and its height
 * has changed, the same fraction of it stays above the edge. */
function restore(scroller: HTMLElement, anchor: Anchor): void {
	const element = anchor.element.isConnected
		? anchor.element
		: anchor.editor?.isConnected && anchor.index !== undefined
			? anchor.editor.children[anchor.index]
			: undefined
	if (!element) return
	const now = at(element, scroller.getBoundingClientRect().top)
	let target = anchor.top
	if (anchor.top < 0 && anchor.height > 0 && now.height !== anchor.height) {
		target = (anchor.top * now.height) / anchor.height
	}
	const delta = now.top - target
	if (Math.abs(delta) >= 0.5) scroller.scrollTop += delta
}

/** Runs change, which may alter heights above or inside the viewport, and keeps the text on
 * screen where it was: the first visible item whose height did not change is held still, or the
 * first visible item when every one changed. */
export function keepAnchor(scroller: HTMLElement, change: () => void): void {
	if (nativeAnchoring()) {
		change()
		return
	}
	const { items, viewTop } = visibleItems(scroller)
	const before = items.map((item) => at(item, viewTop))
	change()
	for (const anchor of before) {
		if (!anchor.element.isConnected) continue
		if (Math.abs(anchor.element.getBoundingClientRect().height - anchor.height) < 0.5) {
			restore(scroller, anchor)
			return
		}
	}
	const first = before.find((anchor) => anchor.element.isConnected)
	if (first) restore(scroller, first)
}

/** The first block in the viewport: a paragraph, heading or the like inside a mounted scene, or
 * otherwise the slot or heading itself. Recorded before a width change, which reflows the text
 * before any script runs. */
export function captureAnchor(scroller: HTMLElement): Anchor | null {
	const { items, viewTop } = visibleItems(scroller)
	const first = items[0]
	if (!first) return null
	const editor = first.firstElementChild
	if (editor?.classList.contains('ProseMirror')) {
		const blocks = editor.children
		const index = firstBelow(blocks, viewTop)
		const block = blocks[index]
		if (block) return { ...at(block, viewTop), editor, index }
	}
	return at(first, viewTop)
}

/** Where element is now, to hold it there with restoreAnchor. */
export function anchorOf(scroller: HTMLElement, element: Element): Anchor {
	return at(element, scroller.getBoundingClientRect().top)
}

/** Scrolls so that the anchor's element is where it was when captured. */
export function restoreAnchor(scroller: HTMLElement, anchor: Anchor): void {
	restore(scroller, anchor)
}
