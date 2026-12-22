// Self-check of the longest-task measurement the budget tests share (measure.ts): a deliberate
// busy loop of about 150 ms in the page must be reported as at least 100 ms, and an idle page
// must not report one. Without this, a measurement that never records reads "0 ms" and passes
// every budget. Chromium only: it is the engine with long task entries, and the one the budgets
// are held in.
import { expect, test } from '@playwright/test'
import { longestTask, observeLongestTask } from './measure'

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')

test('a 150 ms busy loop in the page is measured as a long task', async ({ page }) => {
	await page.goto('./')
	await observeLongestTask(page)
	await page.waitForTimeout(300)
	expect(await longestTask(page), 'an idle page').toBeLessThan(50)

	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				setTimeout(() => {
					const end = performance.now() + 150
					while (performance.now() < end) {
						// Busy: holds the main thread.
					}
					resolve()
				}, 0)
			}),
	)
	const seen = await longestTask(page)
	console.log(`longest task after a 150 ms busy loop: ${seen} ms`)
	expect(seen).toBeGreaterThanOrEqual(100)
})

test('the long task observer alone sees the busy loop', async ({ page }) => {
	await page.goto('./')
	const entries = await page.evaluate(
		() =>
			new Promise<number[]>((resolve) => {
				const seen: number[] = []
				const observer = new PerformanceObserver((list) => {
					for (const entry of list.getEntries()) seen.push(entry.duration)
				})
				observer.observe({ type: 'longtask', buffered: false })
				setTimeout(() => {
					const end = performance.now() + 150
					while (performance.now() < end) {
						// Busy: holds the main thread.
					}
					setTimeout(() => {
						seen.push(...observer.takeRecords().map((entry) => entry.duration))
						resolve(seen)
					}, 100)
				}, 0)
			}),
	)
	console.log(`long task entries: ${JSON.stringify(entries)}`)
	expect(Math.max(0, ...entries)).toBeGreaterThanOrEqual(100)
})
