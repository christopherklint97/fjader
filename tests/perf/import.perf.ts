// Import of a 300,000-word DOCX (docs/specs/15-import.md, "Performance budgets"): from choosing the
// file to the preview shown (Chromium at four times CPU slowdown; the unthrottled time is
// recorded in both engines), from "Create project" to the project open, and the time to
// recompute the preview after removing a boundary. Reading runs on the main thread by design, so
// no main-thread task budget applies to it; the longest task is logged.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { buildLongDocx } from '../../src/features/import/test-fixtures'
import { expectLibrary } from '../e2e/app'
import { choose } from '../e2e/import-steps'
import { test } from '../persistent-context'
import { desktop } from '../viewports'
import { budgets } from './budgets'
import { longestTask, median, observeLongestTask, report, withCpuThrottle } from './measure'

test.use(desktop)

const RECOMPUTES = 5

/** The time from the next click to the next change of the summary line, in the page's clock. */
async function recompute(page: Page): Promise<number> {
	await page.evaluate(() => {
		const w = window as unknown as { __click: number; __was: string }
		w.__click = 0
		w.__was = document.querySelector('.fj-import__summary')?.textContent ?? ''
		document.addEventListener(
			'click',
			() => {
				w.__click = performance.now()
			},
			{ capture: true, once: true },
		)
	})
	await page.locator('.fj-import__item button').first().click()
	const end = await page.waitForFunction(
		() => {
			const w = window as unknown as { __was: string }
			return document.querySelector('.fj-import__summary')?.textContent !== w.__was
				? performance.now()
				: null
		},
		undefined,
		{ polling: 'raf', timeout: 60_000 },
	)
	const start = await page.evaluate(() => (window as unknown as { __click: number }).__click)
	return ((await end.jsonValue()) as number) - start
}

for (const slowdown of [1, 4]) {
	test(`import a 300,000-word DOCX, ${slowdown}x CPU slowdown`, async ({ page }) => {
		test.skip(slowdown > 1 && test.info().project.name !== 'perf-chromium', 'Chromium only')
		test.setTimeout(600_000)
		const dir = mkdtempSync(path.join(tmpdir(), 'fjader-import-perf-'))
		try {
			const { bytes } = await buildLongDocx(300_000)
			// A path, not a buffer: Playwright builds a buffer's File in the page, on the main thread.
			const file = path.join(dir, 'long.docx')
			writeFileSync(file, bytes)
			await page.goto('./')
			await expectLibrary(page)
			if (slowdown > 1) await withCpuThrottle(page, slowdown)
			await observeLongestTask(page)

			const start = Date.now()
			await choose(page, page.getByRole('button', { name: 'Import', exact: true }), file)
			const dialog = page.getByRole('dialog', { name: 'Import' })
			await dialog.locator('.fj-import__summary').waitFor({ timeout: 500_000 })
			const preview = Date.now() - start
			console.log(
				`import-longest-task [${test.info().project.name}, ${slowdown}x]: ${Math.round(await longestTask(page))} ms`,
			)
			if (slowdown > 1) report('import-preview', preview, budgets.importPreview.phone)
			else console.log(`import-preview unthrottled [${test.info().project.name}]: ${preview} ms`)

			const times: number[] = []
			for (let i = 0; i < RECOMPUTES; i++) times.push(await recompute(page))
			if (slowdown > 1) {
				console.log(`import-recompute at 4x [${test.info().project.name}]: ${median(times)} ms`)
			} else {
				report('import-recompute', median(times), budgets.importRecompute.phone)
			}

			if (slowdown === 1) {
				await page.evaluate(() => {
					const w = window as unknown as { __create: number }
					document.addEventListener(
						'click',
						() => {
							w.__create = performance.now()
						},
						{ capture: true, once: true },
					)
				})
				await dialog.getByRole('button', { name: 'Create project' }).click()
				const opened = await page.waitForFunction(
					() => {
						const w = window as unknown as { __create: number }
						const mark = performance
							.getEntriesByName('fjader:project-open')
							.find((entry) => entry.startTime > w.__create)
						return mark ? mark.startTime : null
					},
					undefined,
					{ polling: 'raf', timeout: 120_000 },
				)
				const created = await page.evaluate(
					() => (window as unknown as { __create: number }).__create,
				)
				report(
					'import-create',
					((await opened.jsonValue()) as number) - created,
					budgets.importCreate.phone,
				)
			}
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})
}
