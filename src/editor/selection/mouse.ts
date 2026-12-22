// The mouse across scenes (docs/specs/07-cross-scene-editing.md): Shift with a click, and dragging
// from one scene into another, extend the selection across scenes; dragging near the top or bottom
// edge scrolls. On touch the system's selection stays inside one scene, so this only acts on a mouse;
// a tap ends a selection across scenes, and a swipe, which scrolls, keeps it.
import { Selection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { offsetAtPos } from '../../model/text'
import type { Position, SceneId } from '../../model/types'
import type { ProjectSelection } from '../types'

/** How close to the scroller's top or bottom edge a drag starts scrolling, in CSS pixels. */
const DRAG_EDGE = 40
/** The most a drag scrolls in one frame, in CSS pixels. */
const DRAG_SPEED = 40
/** The column's side padding plus one: a point this far inside the column is over the text. */
const COLUMN_INSET = 17
/** How far a finger may move, in CSS pixels, for its touch to be a tap rather than a swipe. */
const TAP_SLOP = 10

/** A scene slot as the mouse sees it: its place in the manuscript and its editor when mounted. */
export interface MouseScene {
	id: SceneId
	index: number
	view: EditorView | null
}

export interface MouseHost {
	scroller: HTMLElement
	column: HTMLElement
	sceneAt(el: Element | null): MouseScene | undefined
	sceneById(id: SceneId): MouseScene | undefined
	/** The selection across scenes, if there is one. */
	cross(): ProjectSelection | null
	/** The anchor of the selection inside a scene, or inside the caret's scene when none is given. */
	anchorIn(sceneId?: SceneId): Position | null
	setCross(selection: ProjectSelection, focus: boolean): void
	clearCross(): void
	/** Called after a drag scrolled, so the pane mounts what came into view. */
	scrolled(): void
}

/** Listens for the mouse on the scroller; returns a function that stops listening. */
export function attachMouse(host: MouseHost): () => void {
	const { scroller, column } = host
	const doc = scroller.ownerDocument
	const win = doc.defaultView ?? window
	let pointerType = 'mouse'
	let drag: { from: SceneId; x: number; y: number; frame: number | null } | null = null
	/** Where a touch began: a tap ends the selection across scenes, a swipe (which scrolls) does
	 * not. */
	let touch: { id: number; x: number; y: number } | null = null

	const onPointerDown = (event: PointerEvent) => {
		pointerType = event.pointerType
		if (event.button !== 0 || event.target === scroller) return
		if (event.shiftKey && pointerType === 'mouse') return
		if (pointerType !== 'mouse') {
			touch = { id: event.pointerId, x: event.clientX, y: event.clientY }
			return
		}
		host.clearCross()
		const scene = host.sceneAt(event.target as Element)
		if (pointerType === 'mouse' && scene?.view) {
			drag = { from: scene.id, x: event.clientX, y: event.clientY, frame: null }
			doc.addEventListener('pointermove', onDragMove, true)
			doc.addEventListener('pointerup', endDrag, true)
			doc.addEventListener('pointercancel', endDrag, true)
		}
	}

	const onPointerUp = (event: PointerEvent) => {
		const start = touch
		if (!start || event.pointerId !== start.id) return
		touch = null
		const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y)
		if (moved <= TAP_SLOP) host.clearCross()
	}
	// The system took the touch over (a scroll): not a tap.
	const onPointerCancel = (event: PointerEvent) => {
		if (touch && event.pointerId === touch.id) touch = null
	}

	const onMouseDown = (event: MouseEvent) => {
		if (event.button !== 0 || !event.shiftKey || pointerType !== 'mouse') return
		const scene = host.sceneAt(event.target as Element)
		const view = scene?.view
		const cross = host.cross()
		const anchor = cross?.anchor ?? host.anchorIn()
		if (!scene || !view || !anchor || (!cross && anchor.sceneId === scene.id)) return
		const hit = view.posAtCoords({ left: event.clientX, top: event.clientY })
		if (!hit) return
		event.preventDefault()
		event.stopPropagation()
		const head = { sceneId: scene.id, offset: offsetAtPos(view.state.doc, hit.pos) }
		host.setCross({ anchor, head }, true)
	}

	const onDragMove = (event: PointerEvent) => {
		if (!drag) return
		if (!(event.buttons & 1)) return endDrag()
		drag.x = event.clientX
		drag.y = event.clientY
		dragTo()
		drag.frame ??= win.requestAnimationFrame(dragScroll)
	}

	function endDrag() {
		if (drag?.frame) win.cancelAnimationFrame(drag.frame)
		drag = null
		doc.removeEventListener('pointermove', onDragMove, true)
		doc.removeEventListener('pointerup', endDrag, true)
		doc.removeEventListener('pointercancel', endDrag, true)
	}

	/** Extends the selection to the point under the pointer, when that is in another scene. */
	function dragTo() {
		if (!drag) return
		const box = scroller.getBoundingClientRect()
		const col = column.getBoundingClientRect()
		const x = Math.max(col.left + COLUMN_INSET, Math.min(col.right - COLUMN_INSET, drag.x))
		const y = Math.max(box.top + 2, Math.min(box.bottom - 2, drag.y))
		const from = host.sceneById(drag.from)
		const scene = host.sceneAt(doc.elementFromPoint(x, y))
		if (!from?.view || !scene) return
		if (scene.id === from.id) return host.clearCross()
		const view = scene.view
		if (!view) return
		const cross = host.cross()
		const anchor = cross?.anchor ?? host.anchorIn(from.id)
		if (!anchor) return
		const hit = view.posAtCoords({ left: x, top: y })
		const pmDoc = view.state.doc
		const pos = hit
			? hit.pos
			: scene.index > from.index
				? Selection.atStart(pmDoc).head
				: Selection.atEnd(pmDoc).head
		const head = { sceneId: scene.id, offset: offsetAtPos(pmDoc, pos) }
		if (cross && cross.head.sceneId === head.sceneId && cross.head.offset === head.offset) return
		host.setCross({ anchor, head }, false)
	}

	/** While the pointer is near the top or bottom edge, scrolls a little each frame. */
	function dragScroll() {
		if (!drag) return
		drag.frame = null
		const box = scroller.getBoundingClientRect()
		const over =
			drag.y < box.top + DRAG_EDGE
				? drag.y - (box.top + DRAG_EDGE)
				: drag.y > box.bottom - DRAG_EDGE
					? drag.y - (box.bottom - DRAG_EDGE)
					: 0
		if (over === 0) return
		const before = scroller.scrollTop
		scroller.scrollTop += Math.sign(over) * Math.min(DRAG_SPEED, Math.max(2, Math.abs(over) / 2))
		if (scroller.scrollTop === before) return
		host.scrolled()
		dragTo()
		drag.frame = win.requestAnimationFrame(dragScroll)
	}

	scroller.addEventListener('pointerdown', onPointerDown, true)
	scroller.addEventListener('pointerup', onPointerUp, true)
	scroller.addEventListener('pointercancel', onPointerCancel, true)
	scroller.addEventListener('mousedown', onMouseDown, true)
	return () => {
		endDrag()
		scroller.removeEventListener('pointerdown', onPointerDown, true)
		scroller.removeEventListener('pointerup', onPointerUp, true)
		scroller.removeEventListener('pointercancel', onPointerCancel, true)
		scroller.removeEventListener('mousedown', onMouseDown, true)
	}
}
