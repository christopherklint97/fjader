// Runs a job once the project has had time to open and the browser is idle, so that preloading
// never competes with opening (Safari has no requestIdleCallback: the delay alone there).
const SETTLE_MS = 2000

/** Returns the function that cancels the job. */
export function whenIdle(job: () => void): () => void {
	const w: Window & Partial<Pick<Window, 'requestIdleCallback' | 'cancelIdleCallback'>> = window
	const { requestIdleCallback, cancelIdleCallback } = w
	const hasIdle = requestIdleCallback !== undefined && cancelIdleCallback !== undefined
	let idle: number | undefined
	const timer = window.setTimeout(() => {
		if (hasIdle) {
			idle = requestIdleCallback.call(window, job, { timeout: 3000 })
		} else job()
	}, SETTLE_MS)
	return () => {
		window.clearTimeout(timer)
		if (idle !== undefined) cancelIdleCallback?.call(window, idle)
	}
}
