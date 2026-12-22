// Helpers shared by every budget test (architecture.md section 13).
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { COMPARE_CEILING, compared } from './budgets'

export { median, percentile } from './stats'

/** Playwright runs from the repository root. */
export const RESULTS_DIR = path.resolve('tests/perf/results')

/** Slows the page's main thread by `rate` (Chromium only; workers are not slowed). Returns
 * false and does nothing in other engines. */
export async function withCpuThrottle(page: Page, rate: number): Promise<boolean> {
	if (page.context().browser()?.browserType().name() !== 'chromium') return false
	const cdp = await page.context().newCDPSession(page)
	await cdp.send('Emulation.setCPUThrottlingRate', { rate })
	return true
}

export interface PerfResult {
	name: string
	project: string
	value: number
	budget: number
	pass: boolean
	attempt: number
	at: string
}

/** Records a measurement in tests/perf/results/ and fails the test when it is over budget (a
 * compared measure: over its ceiling). The
 * perf projects retry a failed test once, so a measurement fails the job only if it is over
 * budget twice. */
export function report(name: string, value: number, budget: number): void {
	const info = test.info()
	// A compared measure (budgets.ts) is held here only to its ceiling: tests/perf/compare.ts
	// checks it against the base build.
	const limit =
		info.project.name === 'perf-chromium' && name in compared ? budget * COMPARE_CEILING : budget
	const result: PerfResult = {
		name,
		project: info.project.name,
		value: Math.round(value * 100) / 100,
		budget,
		pass: value <= limit,
		attempt: info.retry + 1,
		at: new Date().toISOString(),
	}
	mkdirSync(RESULTS_DIR, { recursive: true })
	const file = `${name}.${info.project.name}.json`.replace(/[^\w.-]+/g, '-')
	writeFileSync(path.join(RESULTS_DIR, file), `${JSON.stringify(result, null, 2)}\n`)
	const note = limit === budget ? '' : `, compared with the base build, ceiling ${limit}`
	console.log(`${name} [${info.project.name}]: ${result.value} (budget ${budget}${note})`)
	expect(
		value,
		`${name} is over ${limit === budget ? 'its budget' : 'its ceiling'} of ${limit}`,
	).toBeLessThanOrEqual(limit)
}

interface TaskProbe {
	__tasks: { longtask: number; lag: number; observer: PerformanceObserver | null; stop: () => void }
}

/** Starts recording the longest main-thread task on this page from now on (Chromium; other
 * engines report 0). Two sources are combined: `longtask` entries (tasks over 50 ms), and the
 * lateness of a 10 ms timer, which a task of that length delays by its own duration. Call it
 * again after a navigation or reload, which discards the page's observers. */
export function observeLongestTask(page: Page): Promise<void> {
	return page.evaluate(() => {
		const w = window as unknown as TaskProbe
		w.__tasks?.stop()
		const state: TaskProbe['__tasks'] = {
			longtask: 0,
			lag: 0,
			observer: null,
			stop: () => {},
		}
		w.__tasks = state
		try {
			state.observer = new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) {
					state.longtask = Math.max(state.longtask, entry.duration)
				}
			})
			state.observer.observe({ type: 'longtask', buffered: false })
		} catch {
			// Long task entries exist in Chromium only.
		}
		const INTERVAL = 10
		let last = performance.now()
		const timer = setInterval(() => {
			const now = performance.now()
			state.lag = Math.max(state.lag, now - last - INTERVAL)
			last = now
		}, INTERVAL)
		state.stop = () => {
			clearInterval(timer)
			state.observer?.disconnect()
		}
	})
}

/** The longest main-thread task since observeLongestTask, in ms. Entries the observer has not
 * delivered yet are collected first: they are queued as a task of their own, so reading right
 * after the work would miss them. */
export function longestTask(page: Page): Promise<number> {
	return page.evaluate(() => {
		const w = window as unknown as TaskProbe
		const state = w.__tasks
		if (!state) throw new Error('observeLongestTask was not called on this page')
		for (const entry of state.observer?.takeRecords() ?? []) {
			state.longtask = Math.max(state.longtask, entry.duration)
		}
		return Math.max(state.longtask, state.lag)
	})
}
