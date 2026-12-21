// Helpers shared by every budget test (architecture.md section 13).
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'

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

/** Records a measurement in tests/perf/results/ and fails the test when it is over budget. The
 * perf projects retry a failed test once, so a measurement fails the job only if it is over
 * budget twice. */
export function report(name: string, value: number, budget: number): void {
	const info = test.info()
	const result: PerfResult = {
		name,
		project: info.project.name,
		value: Math.round(value * 100) / 100,
		budget,
		pass: value <= budget,
		attempt: info.retry + 1,
		at: new Date().toISOString(),
	}
	mkdirSync(RESULTS_DIR, { recursive: true })
	const file = `${name}.${info.project.name}.json`.replace(/[^\w.-]+/g, '-')
	writeFileSync(path.join(RESULTS_DIR, file), `${JSON.stringify(result, null, 2)}\n`)
	console.log(`${name} [${info.project.name}]: ${result.value} (budget ${budget})`)
	expect(value, `${name} is over its budget of ${budget}`).toBeLessThanOrEqual(budget)
}
