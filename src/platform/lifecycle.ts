// Page lifecycle: the moments a phone may give no later chance to save, and the one way the app
// reloads itself.

/** How long reloadApp waits for each beforeReload callback. */
export const BEFORE_RELOAD_LIMIT_MS = 500

function report(error: unknown): void {
	console.error(error)
}

/** Calls fn when the page becomes hidden (visibilitychange) and on pagehide. Returns a function
 * that removes the listeners. */
export function onHidden(fn: () => void | Promise<void>): () => void {
	const run = () => {
		try {
			Promise.resolve(fn()).catch(report)
		} catch (error) {
			report(error)
		}
	}
	const onVisibility = () => {
		if (document.visibilityState === 'hidden') run()
	}
	document.addEventListener('visibilitychange', onVisibility)
	window.addEventListener('pagehide', run)
	return () => {
		document.removeEventListener('visibilitychange', onVisibility)
		window.removeEventListener('pagehide', run)
	}
}

const beforeReloadCallbacks = new Set<() => Promise<void>>()

/** Registers a callback that reloadApp awaits (for at most 500 ms) before reloading. Returns a
 * function that removes it. */
export function beforeReload(fn: () => Promise<void>): () => void {
	const entry = () => fn()
	beforeReloadCallbacks.add(entry)
	return () => {
		beforeReloadCallbacks.delete(entry)
	}
}

function withLimit(promise: Promise<void>, ms: number): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const limit = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, ms)
	})
	return Promise.race([promise.catch(report), limit]).finally(() => clearTimeout(timer))
}

/** Runs every beforeReload callback, each limited to 500 ms, and resolves when all have finished
 * or run out of time. For a caller that must do something between flushing and reloading (the
 * update flow); everyone else calls reloadApp. */
export async function runBeforeReload(): Promise<void> {
	await Promise.all(
		[...beforeReloadCallbacks].map((fn) => {
			let started: Promise<void>
			try {
				started = fn()
			} catch (error) {
				started = Promise.reject(error)
			}
			return withLimit(started, BEFORE_RELOAD_LIMIT_MS)
		}),
	)
}

/** Runs every beforeReload callback, each limited to 500 ms, then reloads the page. */
export async function reloadApp(): Promise<never> {
	await runBeforeReload()
	location.reload()
	return new Promise<never>(() => {})
}
