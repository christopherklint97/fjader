// Runs a job once the browser is idle (Safari has no requestIdleCallback: a timer there).
/** Returns the function that cancels the job. */
export function whenIdle(job: () => void): () => void {
	const w: Window & Partial<Pick<Window, 'requestIdleCallback' | 'cancelIdleCallback'>> = window
	const { requestIdleCallback, cancelIdleCallback } = w
	if (requestIdleCallback && cancelIdleCallback) {
		const id = requestIdleCallback.call(window, job, { timeout: 5000 })
		return () => cancelIdleCallback.call(window, id)
	}
	const id = window.setTimeout(job, 3000)
	return () => window.clearTimeout(id)
}
