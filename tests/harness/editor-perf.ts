// Measurements for tests/perf/editor.perf.ts, run inside the editor harness page. Ported from Spike A
// (spikes/a/src/metrics.ts): keystroke latency from the key event to the first frame after the
// edit, and a tracked paragraph's shift while the pane scrolls.

/** Resolves with the time of the first moment after the next frame is produced. */
export function afterNextPaint(): Promise<number> {
	return new Promise((resolve) => {
		requestAnimationFrame(() => {
			const channel = new MessageChannel()
			channel.port1.onmessage = () => resolve(performance.now())
			channel.port2.postMessage(0)
		})
	})
}

interface PendingKey {
	start: number
	expectsInput: boolean
	sawInput: boolean
	recorded: boolean
}

/** One sample per keystroke: from the key event's timestamp to the first frame after the editor
 * applied it (the `input` event for a character key). */
export class LatencyMeter {
	samples: number[] = []
	private pending: PendingKey | null = null

	constructor(private target: EventTarget) {
		target.addEventListener('keydown', this.onKeydown, true)
		target.addEventListener('input', this.onInput, true)
	}

	private stamp(event: Event): number {
		const now = performance.now()
		return event.timeStamp > 0 && event.timeStamp <= now && now - event.timeStamp < 5000
			? event.timeStamp
			: now
	}

	private record(key: PendingKey, end: number) {
		if (key.recorded) return
		key.recorded = true
		this.samples.push(end - key.start)
		if (this.pending === key) this.pending = null
	}

	private onKeydown = (event: Event) => {
		const e = event as KeyboardEvent
		if (e.metaKey || e.ctrlKey || e.altKey || this.pending) return
		const expectsInput = e.key.length === 1
		if (!expectsInput && e.key !== 'Enter' && e.key !== 'Backspace') return
		const key: PendingKey = { start: this.stamp(e), expectsInput, sawInput: false, recorded: false }
		this.pending = key
		void afterNextPaint().then((end) => {
			if (key.recorded || key.sawInput) return
			if (!key.expectsInput) this.record(key, end)
			else setTimeout(() => this.record(key, end), 300)
		})
	}

	private onInput = () => {
		const key = this.pending
		if (!key || key.recorded) return
		key.sawInput = true
		void afterNextPaint().then((end) => this.record(key, end))
	}

	stop(): number[] {
		this.target.removeEventListener('keydown', this.onKeydown, true)
		this.target.removeEventListener('input', this.onInput, true)
		return this.samples
	}
}

export interface ScrollResult {
	frames: number
	samples: number
	maxShiftPx: number
	frameMax: number
	/** The longest time a slot intersecting the viewport stayed unmounted. */
	maxBlankMs: number
	distancePx: number
	/** Where the largest shift was seen, for the log. */
	worst: string
}

const isMounted = (slot: Element) =>
	slot.firstElementChild?.classList.contains('ProseMirror') === true

/** Picks a block near the middle of the viewport to watch. */
function pickReference(scroller: HTMLElement): HTMLElement | null {
	const rect = scroller.getBoundingClientRect()
	const x = rect.left + rect.width / 2
	for (const fraction of [0.45, 0.3, 0.6, 0.2, 0.75]) {
		const hit = document.elementFromPoint(x, rect.top + rect.height * fraction)
		const block = hit?.closest<HTMLElement>('p, h3, h4, h5, hr, blockquote, .folder-title')
		if (block && scroller.contains(block)) return block
	}
	return null
}

/** Called once per frame with how far the scroll moved since the last frame; records how far a
 * tracked block moved beyond that, frame lengths, and blank slots. */
export class ShiftTracker {
	private ref: HTMLElement | null = null
	private expectedTop = 0
	private lastFrame = 0
	private blankSince = new Map<Element, number>()
	result: ScrollResult = {
		frames: 0,
		samples: 0,
		maxShiftPx: 0,
		frameMax: 0,
		maxBlankMs: 0,
		distancePx: 0,
		worst: '',
	}
	private mounted = ''

	constructor(private scroller: HTMLElement) {}

	frame(now: number, moved: number) {
		const result = this.result
		result.frames++
		if (this.lastFrame) result.frameMax = Math.max(result.frameMax, now - this.lastFrame)
		this.lastFrame = now
		result.distancePx += Math.abs(moved)
		const box = this.scroller.getBoundingClientRect()
		const mounted = [...this.scroller.querySelectorAll<HTMLElement>('.slot')]
			.filter(isMounted)
			.map((slot) => slot.dataset.sceneId)
			.join(' ')
		if (this.ref?.isConnected) {
			const top = this.ref.getBoundingClientRect().top
			const shift = Math.abs(top - (this.expectedTop - moved))
			result.samples++
			if (shift > result.maxShiftPx) {
				const scene = this.ref.closest<HTMLElement>('.slot')?.dataset.sceneId
				result.worst = `${this.ref.tagName} in ${scene ?? '-'} at ${Math.round(top - box.top)} px, moved ${moved.toFixed(1)}; mounted ${this.mounted} -> ${mounted}`
			}
			result.maxShiftPx = Math.max(result.maxShiftPx, shift)
			this.expectedTop = top
			if (top < box.top + box.height * 0.1 || top > box.top + box.height * 0.8) this.ref = null
		} else {
			this.ref = null
		}
		if (!this.ref) {
			this.ref = pickReference(this.scroller)
			if (this.ref) this.expectedTop = this.ref.getBoundingClientRect().top
		}
		// Blank: a slot intersecting the viewport without its editor.
		const visible = new Set<Element>()
		for (const slot of this.scroller.querySelectorAll('.slot')) {
			const r = slot.getBoundingClientRect()
			if (r.bottom <= box.top || r.top >= box.bottom) continue
			visible.add(slot)
			if (isMounted(slot)) this.blankSince.delete(slot)
			else if (!this.blankSince.has(slot)) this.blankSince.set(slot, now)
		}
		for (const [slot, since] of this.blankSince) {
			if (!visible.has(slot)) this.blankSince.delete(slot)
			else result.maxBlankMs = Math.max(result.maxBlankMs, now - since)
		}
		this.mounted = mounted
	}
}

/** Scroll driven from script, one step per frame: `velocity(t)` in px/s (negative is up) at t ms;
 * ends when it returns 0. A slow frame takes a bigger step, as a finger or a fling would. */
export function scrollScripted(
	scroller: HTMLElement,
	velocity: (elapsed: number) => number,
	write: (top: number) => void = (top) => {
		scroller.scrollTop = top
	},
): Promise<ScrollResult> {
	return new Promise((resolve) => {
		const tracker = new ShiftTracker(scroller)
		let start = 0
		let last = 0
		let moved = 0
		const step = (now: number) => {
			tracker.frame(now, moved)
			const v = velocity(now - start)
			if (v === 0) {
				resolve(tracker.result)
				return
			}
			const dt = Math.min(100, now - last)
			last = now
			const before = scroller.scrollTop
			write(before + (v * dt) / 1000)
			moved = scroller.scrollTop - before
			requestAnimationFrame(step)
		}
		requestAnimationFrame((now) => {
			start = now
			last = now
			step(now)
		})
	})
}

/** The velocity profiles of Spike A: slow is 600 px/s up then down for `seconds` each; fling starts
 * at 12,000 px/s and decays with a 1.2 s time constant, up, then down. */
export function velocityOf(kind: 'slow' | 'fling', seconds = 6): (t: number) => number {
	if (kind === 'slow') {
		const half = seconds * 1000
		return (t) => (t < half ? -600 : t < 2 * half ? 600 : 0)
	}
	const v0 = 12_000
	const tau = 1200
	const span = tau * Math.log(v0 / 60)
	return (t) => {
		if (t < span) return -v0 * Math.exp(-t / tau)
		if (t < 2 * span) return v0 * Math.exp(-(t - span) / tau)
		return 0
	}
}

/** Watches a scroll the browser performs itself (a real touch fling). Corrections the pane makes
 * to scrollTop are not movement; `corrections()` returns their running total. */
export function watchScroll(scroller: HTMLElement, corrections: () => number) {
	const tracker = new ShiftTracker(scroller)
	let running = true
	let lastTop = scroller.scrollTop
	let lastCorrection = corrections()
	const loop = (now: number) => {
		if (!running) return
		const top = scroller.scrollTop
		const correction = corrections()
		tracker.frame(now, top - lastTop - (correction - lastCorrection))
		lastTop = top
		lastCorrection = correction
		requestAnimationFrame(loop)
	}
	requestAnimationFrame(loop)
	return {
		stop(): ScrollResult {
			running = false
			return tracker.result
		},
	}
}

/** Counts the pane's writes to scrollTop, so that a watched scroll can tell them from the
 * browser's own movement. Writes made inside `driving` are not counted. */
export function countCorrections(scroller: HTMLElement) {
	const proto = Object.getOwnPropertyDescriptor(
		Element.prototype,
		'scrollTop',
	) as PropertyDescriptor
	let total = 0
	let driving = false
	Object.defineProperty(scroller, 'scrollTop', {
		configurable: true,
		get() {
			return proto.get?.call(this)
		},
		set(value: number) {
			const before = proto.get?.call(this) as number
			proto.set?.call(this, value)
			if (!driving) total += (proto.get?.call(this) as number) - before
		},
	})
	return {
		total: () => total,
		drive<T>(fn: () => T): T {
			driving = true
			try {
				return fn()
			} finally {
				driving = false
			}
		},
	}
}
