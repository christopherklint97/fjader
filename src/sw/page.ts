// The page side of updates (architecture.md section 11): registers the service worker, checks for
// a new build, applies a waiting one at a moment that cannot interrupt typing, and reloads a page
// whose controlling worker belongs to another build.
import { BUILD_ID } from '../platform/build'
import { beforeReload, onHidden, reloadApp, runBeforeReload } from '../platform/lifecycle'

export interface UpdateTimings {
	/** How long the document must be free of typing before a page on another build reloads. */
	quietMs: number
	/** How often a visible page asks for an update. */
	checkMs: number
	/** While an update waits, how often to look whether the project has been closed. */
	pollMs: number
	/** How long to wait for the worker's answer to `{ type: 'build-id' }`. */
	answerMs: number
	/** How long to wait for the new worker to take control before reloading anyway. */
	takeoverMs: number
	/** A page does not reload itself for a build mismatch twice within this time. */
	guardMs: number
}

export const TIMINGS: UpdateTimings = {
	quietMs: 2000,
	checkMs: 60 * 60 * 1000,
	pollMs: 1000,
	answerMs: 3000,
	takeoverMs: 5000,
	guardMs: 30_000,
}

export interface UpdateEnv {
	container: ServiceWorkerContainer | undefined
	document: Pick<Document, 'visibilityState' | 'addEventListener'>
	buildId: string
	onHidden: (fn: () => void) => () => void
	runBeforeReload: () => Promise<void>
	reload: () => void
	session: Pick<Storage, 'getItem' | 'setItem'> | undefined
	timings: UpdateTimings
}

/** Events that count as typing: while they keep arriving, a page on another build does not
 * reload. */
const TYPING_EVENTS = ['keydown', 'input', 'compositionstart', 'compositionupdate'] as const

const GUARD_KEY = 'fjader-update-reload'

function report(error: unknown): void {
	console.warn('update:', error)
}

export interface Updates {
	start(opts: { projectOpen: () => boolean }): void
	ready(): boolean
	subscribe(listener: () => void): () => void
	apply(): Promise<never>
}

export function createUpdates(env: UpdateEnv): Updates {
	const { container, document, timings } = env
	let started = false
	let projectOpen: () => boolean = () => false
	let registration: ServiceWorkerRegistration | null = null
	/** A verified build that waits to activate. */
	let waiting: ServiceWorker | null = null
	/** The controlling worker is another build's. */
	let mismatch = false
	let applying: Promise<never> | null = null
	let quietTimer: ReturnType<typeof setTimeout> | undefined
	let pollTimer: ReturnType<typeof setInterval> | undefined
	let composing = false
	const listeners = new Set<() => void>()

	const hidden = () => document.visibilityState === 'hidden'
	const ready = () => waiting !== null || mismatch
	const notify = () => {
		for (const listener of listeners) listener()
	}

	function apply(): Promise<never> {
		if (applying) return applying
		clearTimeout(quietTimer)
		clearInterval(pollTimer)
		const worker = waiting ?? registration?.waiting ?? null
		applying = (async () => {
			await env.runBeforeReload()
			if (worker && container && worker.state === 'installed') {
				const takenOver = new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, timings.takeoverMs)
					container.addEventListener(
						'controllerchange',
						() => {
							clearTimeout(timer)
							resolve()
						},
						{ once: true },
					)
				})
				worker.postMessage({ type: 'activate' })
				await takenOver
				// Text typed while the new worker took over is saved too.
				await env.runBeforeReload()
			}
			env.reload()
			return new Promise<never>(() => {})
		})()
		return applying
	}

	/** Applies a waiting update now if the page is hidden or no project is open. */
	function applyIfIdle(): void {
		if (!applying && waiting && (hidden() || !projectOpen())) void apply()
	}

	function setWaiting(worker: ServiceWorker): void {
		if (waiting === worker) return
		waiting = worker
		worker.addEventListener('statechange', () => {
			if (worker.state === 'redundant' && waiting === worker) {
				waiting = null
				clearInterval(pollTimer)
				notify()
			}
		})
		notify()
		applyIfIdle()
		clearInterval(pollTimer)
		pollTimer = setInterval(applyIfIdle, timings.pollMs)
	}

	function track(reg: ServiceWorkerRegistration): void {
		// A worker that finishes installing while another is active waits: that is an update. The
		// very first worker activates by itself and is not one.
		if (reg.waiting && reg.active) setWaiting(reg.waiting)
		reg.addEventListener('updatefound', () => {
			const worker = reg.installing
			if (!worker) return
			worker.addEventListener('statechange', () => {
				if (worker.state === 'installed' && reg.active) setWaiting(worker)
			})
		})
	}

	function check(): void {
		registration?.update().catch(report)
	}

	function armQuiet(): void {
		clearTimeout(quietTimer)
		quietTimer = setTimeout(() => {
			if (composing) armQuiet()
			else void apply()
		}, timings.quietMs)
	}

	function onTyping(event: Event): void {
		if (event.type === 'compositionstart') composing = true
		if (mismatch && !applying) armQuiet()
	}

	function guardAllows(): boolean {
		try {
			const last = Number(env.session?.getItem(GUARD_KEY) ?? 0)
			if (Date.now() - last < timings.guardMs) return false
			env.session?.setItem(GUARD_KEY, String(Date.now()))
		} catch {}
		return true
	}

	function askBuildId(worker: ServiceWorker): Promise<string | null> {
		return new Promise((resolve) => {
			const channel = new MessageChannel()
			const timer = setTimeout(() => resolve(null), timings.answerMs)
			channel.port1.onmessage = (event: MessageEvent) => {
				clearTimeout(timer)
				const id = (event.data as { buildId?: unknown } | null)?.buildId
				resolve(typeof id === 'string' ? id : null)
			}
			worker.postMessage({ type: 'build-id' }, [channel.port2])
		})
	}

	/** Asks the controlling worker for its build; on a mismatch, reloads at once when that cannot
	 * disturb the writer, and otherwise after two seconds without typing. */
	async function checkController(): Promise<void> {
		const controller = container?.controller
		if (!controller || mismatch || applying) return
		// A worker that is starting up may miss the first question: ask once more.
		const id = (await askBuildId(controller)) ?? (await askBuildId(controller))
		if (id === null || id === env.buildId || mismatch) return
		mismatch = true
		notify()
		// A worker that keeps serving another build (its cache lost) must not cause a reload loop;
		// the notice stays and "Update now" still works.
		if (!guardAllows()) return
		if (hidden() || !projectOpen()) void apply()
		else armQuiet()
	}

	return {
		start(opts) {
			projectOpen = opts.projectOpen
			if (started || !container) return
			started = true
			for (const type of TYPING_EVENTS) document.addEventListener(type, onTyping, true)
			document.addEventListener(
				'compositionend',
				(event) => {
					composing = false
					onTyping(event)
				},
				true,
			)
			container.addEventListener('controllerchange', () => {
				void checkController()
			})
			void checkController()
			env.onHidden(() => {
				if (ready()) void apply()
			})
			document.addEventListener('visibilitychange', () => {
				if (!hidden()) check()
			})
			setInterval(() => {
				if (!hidden()) check()
			}, timings.checkMs)
			container
				.register('./sw.js', { scope: './', updateViaCache: 'none' })
				.then((reg) => {
					registration = reg
					track(reg)
					// register() does not look for a new build when the worker is already registered.
					if (reg.active) check()
				})
				.catch(report)
		},
		ready,
		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		apply,
	}
}

let instance: Updates | null = null

function updates(): Updates {
	if (!instance) {
		let session: Storage | undefined
		try {
			session = sessionStorage
		} catch {}
		instance = createUpdates({
			container: 'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
			document,
			buildId: BUILD_ID,
			onHidden,
			runBeforeReload,
			reload: () => location.reload(),
			session,
			timings: TIMINGS,
		})
	}
	return instance
}

/** What the inline recovery script in index.html calls instead of location.reload(), so that a
 * recovery reload flushes storage like any other: `window.__fjader.reloadApp()`. */
export interface PageHooks {
	reloadApp: () => Promise<never>
	beforeReload: (fn: () => Promise<void>) => () => void
}

/** Registers the service worker and runs the update flow for this page. */
export function startUpdates(opts: { projectOpen: () => boolean }): void {
	;(window as unknown as { __fjader?: PageHooks }).__fjader = { reloadApp, beforeReload }
	updates().start(opts)
}

/** True while a verified build waits, or while this page runs under another build's worker. */
export function updateReady(): boolean {
	return updates().ready()
}

export function subscribeUpdates(listener: () => void): () => void {
	return updates().subscribe(listener)
}

/** Runs the beforeReload callbacks, activates the waiting build, and reloads. */
export function applyUpdate(): Promise<never> {
	return updates().apply()
}
