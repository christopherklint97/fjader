// DOCX export of the fixture (docs/specs/14-docx-export.md, "Performance budgets"): from "Export"
// to the file being handed over, at four times CPU slowdown in Chromium; the unthrottled time is
// recorded in both engines. No main-thread task over the budget during the export.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { importFixture, openExportDialog } from '../e2e/export-fixture'
import { test } from '../persistent-context'
import { desktop } from '../viewports'
import { budgets } from './budgets'
import { longestTask, observeLongestTask, report, withCpuThrottle } from './measure'

const FIXTURE_FILE = path.join(import.meta.dirname, '..', '..', 'dist-harness', 'fixture.fjader')

test.skip(!existsSync(FIXTURE_FILE), 'needs the fixture: bun run build:harness')
test.use(desktop)

for (const slowdown of [1, 4]) {
	test(`export the fixture, ${slowdown}x CPU slowdown`, async ({ page }) => {
		test.skip(slowdown > 1 && test.info().project.name !== 'perf-chromium', 'Chromium only')
		test.setTimeout(300_000)
		await importFixture(page)
		const dialog = await openExportDialog(page)
		await observeLongestTask(page)
		if (slowdown > 1) await withCpuThrottle(page, slowdown)
		const downloading = page.waitForEvent('download', { timeout: 280_000 })
		const start = Date.now()
		await dialog.getByRole('button', { name: 'Export', exact: true }).click()
		await downloading
		const elapsed = Date.now() - start
		if (slowdown > 1) {
			report('export-fixture', elapsed, budgets.exportFixture.phone)
			report('export-longest-task', await longestTask(page), budgets.exportLongestTask.phone)
		} else {
			console.log(`export-fixture unthrottled [${test.info().project.name}]: ${elapsed} ms`)
		}
	})
}
