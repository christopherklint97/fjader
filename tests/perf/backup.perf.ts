// Backup of the fixture (docs/specs/13-backup.md, "Performance budgets"): the export from choosing
// "Export backup" to the bytes handed to saveFile, the file's size, the restore from choosing the
// file to the project listed, and (Chromium, the only engine with long task entries) the longest
// main-thread task during them. Chromium runs at four times CPU slowdown (architecture.md
// section 13; the storage work is in a worker, which the slowdown does not reach); each time is
// the median of five runs.
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expectLibrary } from '../e2e/app'
import { importFixture } from '../e2e/export-fixture'
import { test } from '../persistent-context'
import { desktop } from '../viewports'
import { budgets } from './budgets'
import { FIXTURE } from './fixture-shape'
import { median, report, withCpuThrottle } from './measure'

const FIXTURE_FILE = path.join(import.meta.dirname, '..', '..', 'dist-harness', 'fixture.fjader')
const RUNS = 5

test.skip(!existsSync(FIXTURE_FILE), 'needs the fixture: bun run build:harness')
test.use(desktop)

interface Timing {
	__start: number
	__end: number
	__longest: number
}

/** Records the longest main-thread task on this page from now on. */
function observeLongTasks(page: Page): Promise<void> {
	return page.evaluate(() => {
		const w = window as unknown as Timing
		w.__longest = 0
		try {
			new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) w.__longest = Math.max(w.__longest, entry.duration)
			}).observe({ type: 'longtask', buffered: false })
		} catch {
			// Long task entries exist in Chromium only.
		}
	})
}

/** Starts a measure at the next event of this type. */
function startAt(page: Page, type: 'click' | 'change'): Promise<void> {
	return page.evaluate((type) => {
		const w = window as unknown as Timing
		w.__start = 0
		w.__end = 0
		document.addEventListener(
			type,
			() => {
				if (!w.__start) w.__start = performance.now()
			},
			{ capture: true, once: true },
		)
	}, type)
}

async function elapsed(page: Page): Promise<number> {
	const { start, end } = await page.evaluate(() => {
		const w = window as unknown as Timing
		return { start: w.__start, end: w.__end }
	})
	if (!(start > 0 && end > start)) throw new Error(`not measured: start ${start}, end ${end}`)
	return end - start
}

const longest = (page: Page) =>
	page.evaluate(() => (window as unknown as { __longest: number }).__longest)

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
	await observeLongTasks(page)
	await withCpuThrottle(page, 4)

	const exports: number[] = []
	let file = ''
	for (let i = 0; i < RUNS; i++) {
		await page.getByRole('button', { name: 'Project menu' }).click()
		await startAt(page, 'click')
		const downloading = page.waitForEvent('download', { timeout: 120_000 })
		await page.locator('.fj-menu__item', { hasText: 'Export backup' }).click()
		const download = await downloading
		exports.push(await elapsed(page))
		file = await download.path()
		// Time for this backup to be recorded (markBackedUp) before the next one starts; a second
		// start while one runs is ignored.
		await page.waitForTimeout(1000)
	}
	report('backup-export', median(exports), budgets.backup.export.phone)
	report('backup-size-mb', statSync(file).size / 2 ** 20, budgets.backup.sizeMb.phone)
	if (chromium) {
		report('backup-export-longest-task', await longest(page), budgets.backup.longestTask.phone)
	}

	// A fresh library page, so that closing the project is not counted in the restore.
	await page.goto('./#/')
	await expectLibrary(page)
	await page.reload()
	await expectLibrary(page)
	await observeLongTasks(page)
	await withCpuThrottle(page, 4)
	const restores: number[] = []
	for (let i = 1; i <= RUNS; i++) {
		await startAt(page, 'change')
		// A path, not a buffer: Playwright builds a buffer's File in the page, on the main thread.
		await page.locator('input[type="file"]').setInputFiles(file)
		await page.waitForFunction(
			(count) => {
				const listed =
					[...document.querySelectorAll('.fj-projects__open')].filter((e) =>
						e.textContent?.includes('(restored'),
					).length >= count
				const w = window as unknown as Timing
				if (listed && !w.__end) w.__end = performance.now()
				return listed
			},
			i,
			{ polling: 'raf', timeout: 120_000 },
		)
		restores.push(await elapsed(page))
	}
	report('backup-restore', median(restores), budgets.backup.restore.phone)
	if (chromium) {
		report('backup-restore-longest-task', await longest(page), budgets.backup.longestTask.phone)
	}
})
