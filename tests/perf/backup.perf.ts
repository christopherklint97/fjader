// Backup of the fixture (docs/specs/13-backup.md, "Performance budgets"): the export from choosing
// "Export backup" to the bytes handed to saveFile, the file's size, the restore from choosing the
// file to the project listed, and (Chromium, the only engine with long task entries) the longest
// main-thread task during each.
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expectLibrary } from '../e2e/app'
import { importFixture } from '../e2e/export-fixture'
import { test } from '../persistent-context'
import { desktop } from '../viewports'
import { budgets } from './budgets'
import { FIXTURE } from './fixture-shape'
import { report } from './measure'

const FIXTURE_FILE = path.join(import.meta.dirname, '..', '..', 'dist-harness', 'fixture.fjader')

test.skip(!existsSync(FIXTURE_FILE), 'needs the fixture: bun run build:harness')
test.use(desktop)

interface Timing {
	__start: number
	__end: number
	__longest: number
}

/** Watches long tasks from now on, and records the time of the event that starts the measure. */
function watch(page: Page, startEvent: 'click' | 'change'): Promise<void> {
	return page.evaluate((type) => {
		const w = window as unknown as Timing
		w.__start = 0
		w.__end = 0
		w.__longest = 0
		document.addEventListener(
			type,
			() => {
				if (!w.__start) w.__start = performance.now()
			},
			{ capture: true, once: true },
		)
		try {
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) w.__longest = Math.max(w.__longest, entry.duration)
			}).observe({ type: 'longtask', buffered: false })
		} catch {
			// Long task entries exist in Chromium only.
		}
	}, startEvent)
}

const timing = (page: Page) =>
	page.evaluate(() => {
		const w = window as unknown as Timing
		return { elapsed: w.__end - w.__start, longest: w.__longest }
	})

test('export and restore the fixture as a backup', async ({ page }) => {
	test.setTimeout(300_000)
	const chromium = test.info().project.name === 'perf-chromium'
	await importFixture(page)
	await page.goto(`./#/p/${FIXTURE.projectId}`)
	await page.getByRole('heading', { level: 1, name: FIXTURE.title }).waitFor()
	await page
		.getByRole('status')
		.filter({ hasText: /^Saved$/ })
		.waitFor()

	await page.getByRole('button', { name: 'Project menu' }).click()
	// The end: saveFile turns the bytes into a download link.
	await page.evaluate(() => {
		const w = window as unknown as Timing
		const create = URL.createObjectURL.bind(URL)
		URL.createObjectURL = (object: Blob | MediaSource) => {
			if (object instanceof File && object.name.endsWith('.fjader') && !w.__end) {
				w.__end = performance.now()
			}
			return create(object)
		}
	})
	await watch(page, 'click')
	const downloading = page.waitForEvent('download', { timeout: 120_000 })
	await page.locator('.fj-menu__item', { hasText: 'Export backup' }).click()
	const download = await downloading
	const exported = await timing(page)
	report('backup-export', exported.elapsed, budgets.backup.export.phone)
	const file = await download.path()
	report('backup-size-mb', statSync(file).size / 2 ** 20, budgets.backup.sizeMb.phone)
	if (chromium)
		report('backup-export-longest-task', exported.longest, budgets.backup.longestTask.phone)

	// A fresh library page, so that closing the project is not counted in the restore.
	await page.goto('./#/')
	await expectLibrary(page)
	await page.reload()
	await expectLibrary(page)
	await watch(page, 'change')
	// A path, not a buffer: Playwright builds a buffer's File in the page, on the main thread.
	await page.locator('input[type="file"]').setInputFiles(file)
	await page.waitForFunction(
		() => {
			const listed = [...document.querySelectorAll('.fj-projects__open')].some((e) =>
				e.textContent?.includes('(restored'),
			)
			const w = window as unknown as Timing
			if (listed && !w.__end) w.__end = performance.now()
			return listed
		},
		undefined,
		{ polling: 'raf', timeout: 120_000 },
	)
	const restored = await timing(page)
	report('backup-restore', restored.elapsed, budgets.backup.restore.phone)
	if (chromium)
		report('backup-restore-longest-task', restored.longest, budgets.backup.longestTask.phone)
})
