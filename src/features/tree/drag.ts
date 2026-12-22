// Dragging rows with a mouse, a pen or a finger, on pointer events (HTML drag and drop does not
// start from a touch). A drag starts from a row's handle once the pointer has moved a few pixels;
// on a touch screen it also starts from a long press anywhere on a row, and from then on the list
// does not scroll under the finger. Where the row would land is decided by the panel (`target`).
import type { DropZone } from './plan'

export const LONG_PRESS_MS = 450
const HANDLE_SLOP = 4
const PRESS_SLOP = 8
const EDGE = 40

export interface DropTarget {
	id: string
	zone: DropZone
}

export interface DragHooks {
	/** The drop target under the pointer for the dragged row: the row hovered and the part of it
	 * (fraction of its height from the top), or null when the row cannot go there. */
	target(dragged: string, over: string, fraction: number): DropTarget | null
	start(id: string): void
	/** The target changed (null: none). */
	hover(target: DropTarget | null): void
	/** The pointer was released: over a target, or over none. */
	drop(id: string, target: DropTarget | null): void
	end(): void
}

interface Pending {
	id: string
	pointerId: number
	x: number
	y: number
	handle: boolean
	timer: ReturnType<typeof setTimeout> | null
}

/** Starts listening for drags on a list of rows (elements with data-node-id and, inside them,
 * handles marked data-handle). Returns the function that stops. */
export function attachDrag(list: HTMLElement, hooks: DragHooks): () => void {
	let pending: Pending | null = null
	let active: { id: string; target: DropTarget | null; x: number; y: number } | null = null
	let frame = 0

	const same = (a: DropTarget | null, b: DropTarget | null) =>
		a === b || (a !== null && b !== null && a.id === b.id && a.zone === b.zone)

	const locate = () => {
		if (!active) return
		const el = document.elementFromPoint(active.x, active.y)
		const row = el?.closest<HTMLElement>('[data-node-id]')
		let target: DropTarget | null = null
		if (row && list.contains(row) && row.dataset.nodeId) {
			const rect = row.getBoundingClientRect()
			const fraction = rect.height > 0 ? (active.y - rect.top) / rect.height : 0.5
			target = hooks.target(active.id, row.dataset.nodeId, fraction)
		}
		if (!same(target, active.target)) {
			active.target = target
			hooks.hover(target)
		}
	}

	const scrollStep = () => {
		frame = 0
		if (!active) return
		const rect = list.getBoundingClientRect()
		const speed =
			active.y < rect.top + EDGE
				? -Math.ceil((rect.top + EDGE - active.y) / 4)
				: active.y > rect.bottom - EDGE
					? Math.ceil((active.y - (rect.bottom - EDGE)) / 4)
					: 0
		if (speed === 0) return
		list.scrollTop += speed
		locate()
		frame = requestAnimationFrame(scrollStep)
	}

	const stop = () => {
		if (pending?.timer) clearTimeout(pending.timer)
		pending = null
		if (frame) cancelAnimationFrame(frame)
		frame = 0
		window.removeEventListener('pointermove', onMove, true)
		window.removeEventListener('pointerup', onUp, true)
		window.removeEventListener('pointercancel', onCancel, true)
		window.removeEventListener('keydown', onKey, true)
		list.removeAttribute('data-dragging')
		if (active) {
			active = null
			hooks.end()
		}
	}

	const begin = (from: Pending, x: number, y: number) => {
		if (from.timer) clearTimeout(from.timer)
		from.timer = null
		active = { id: from.id, target: null, x, y }
		list.setAttribute('data-dragging', '')
		if ('vibrate' in navigator) navigator.vibrate(8)
		hooks.start(from.id)
		locate()
	}

	function onMove(e: PointerEvent) {
		if (e.pointerId !== (pending?.pointerId ?? -1)) return
		if (active) {
			active.x = e.clientX
			active.y = e.clientY
			locate()
			if (!frame) frame = requestAnimationFrame(scrollStep)
			return
		}
		if (!pending) return
		const moved = Math.hypot(e.clientX - pending.x, e.clientY - pending.y)
		if (pending.handle && moved >= HANDLE_SLOP) {
			begin(pending, e.clientX, e.clientY)
		} else if (!pending.handle && moved > PRESS_SLOP) {
			// The finger moved before the press was long enough: the writer is scrolling.
			stop()
		}
	}

	function onUp(e: PointerEvent) {
		if (e.pointerId !== (pending?.pointerId ?? -1)) return
		if (active) {
			const { id, target } = active
			// The click that ends a drag must not also choose the row under the pointer.
			const swallow = (ev: Event) => {
				ev.stopPropagation()
				ev.preventDefault()
			}
			list.addEventListener('click', swallow, { capture: true, once: true })
			setTimeout(() => list.removeEventListener('click', swallow, true), 400)
			stop()
			hooks.drop(id, target)
		} else stop()
	}

	function onCancel(e: PointerEvent) {
		if (e.pointerId === (pending?.pointerId ?? -1)) stop()
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape' && active) {
			e.preventDefault()
			e.stopPropagation()
			stop()
		}
	}

	const onDown = (e: PointerEvent) => {
		if (pending || active) return
		if (e.pointerType === 'mouse' && e.button !== 0) return
		const el = e.target
		if (!(el instanceof Element)) return
		const row = el.closest<HTMLElement>('[data-node-id]')
		if (!row || !list.contains(row) || !row.dataset.nodeId) return
		if (el.closest('input, textarea, select')) return
		const handle = el.closest('[data-handle]') !== null
		// Only the handle starts a drag with a mouse; a finger may also press and hold a row.
		if (!handle && (e.pointerType !== 'touch' || el.closest('button'))) return
		const next: Pending = {
			id: row.dataset.nodeId,
			pointerId: e.pointerId,
			x: e.clientX,
			y: e.clientY,
			handle,
			timer: null,
		}
		pending = next
		if (handle && e.pointerType !== 'touch') e.preventDefault() // no text selection, no focus change
		if (!handle) {
			next.timer = setTimeout(() => {
				if (pending === next) begin(next, next.x, next.y)
			}, LONG_PRESS_MS)
		}
		window.addEventListener('pointermove', onMove, true)
		window.addEventListener('pointerup', onUp, true)
		window.addEventListener('pointercancel', onCancel, true)
		window.addEventListener('keydown', onKey, true)
	}

	// A long press on a touch screen would otherwise open the system menu, and a moving finger
	// would scroll the list while a row is being dragged.
	const onContextMenu = (e: Event) => {
		if (pending || active) e.preventDefault()
	}
	const onTouchMove = (e: TouchEvent) => {
		if (active && e.cancelable) e.preventDefault()
	}

	list.addEventListener('pointerdown', onDown)
	list.addEventListener('contextmenu', onContextMenu)
	list.addEventListener('touchmove', onTouchMove, { passive: false })
	return () => {
		stop()
		list.removeEventListener('pointerdown', onDown)
		list.removeEventListener('contextmenu', onContextMenu)
		list.removeEventListener('touchmove', onTouchMove)
	}
}
