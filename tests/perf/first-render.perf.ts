import { test } from '@playwright/test'
import { budgets } from './budgets'
import { median, report, withCpuThrottle } from './measure'

const RUNS = 5

// The time from navigation to the shell's first render, read from the mark the app sets
// (App.tsx, 'fjader:first-render'), which is relative to the start of the navigation. The empty
// shell has no budget of its own; it must at least fit in the cold open-project budget.
test('navigation to first render', async ({ context }) => {
	const runs: number[] = []
	for (let i = 0; i < RUNS; i++) {
		const page = await context.newPage()
		await withCpuThrottle(page, 4)
		await page.goto('./')
		const mark = await page.waitForFunction(() => {
			const entry = performance.getEntriesByName('fjader:first-render')[0]
			return entry ? entry.startTime : null
		})
		runs.push((await mark.jsonValue()) as number)
		await page.close()
	}
	report('shell-first-render', median(runs), budgets.openProject.cold.phone)
})
