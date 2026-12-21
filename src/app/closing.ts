// Projects this page is still closing. Leaving a project closes it in the background; the library
// and the next open wait for that, so that they never find the project locked by this very page.
const closing = new Set<Promise<unknown>>()

export function trackClose(promise: Promise<unknown>): void {
	closing.add(promise)
	void promise.finally(() => closing.delete(promise)).catch(() => {})
}

/** Resolves once every project this page was closing is closed (or failed to close). */
export async function projectsClosed(): Promise<void> {
	await Promise.allSettled([...closing])
}
