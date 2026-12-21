// Statistics for budget tests, free of Playwright so that bun test can check them.

/** The median of a list of runs (at least five per timing). */
export function median(runs: readonly number[]): number {
	if (runs.length === 0) throw new Error('median of no runs')
	const sorted = [...runs].sort((a, b) => a - b)
	const mid = Math.floor(sorted.length / 2)
	return sorted.length % 2 === 1
		? (sorted[mid] as number)
		: ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
}

/** The p-th percentile (0 to 100) by the nearest-rank method. */
export function percentile(samples: readonly number[], p: number): number {
	if (samples.length === 0) throw new Error('percentile of no samples')
	if (p < 0 || p > 100) throw new Error(`percentile ${p} is outside 0 to 100`)
	const sorted = [...samples].sort((a, b) => a - b)
	const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
	return sorted[rank - 1] as number
}
