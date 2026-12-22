// DOCX export (docs/specs/14-docx-export.md, criteria 11 to 13). The fixture is built by
// `bun run build:harness`.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '../persistent-context'
import { desktop } from '../viewports'
import { expectNoA11yViolations } from './axe'
import { docxParagraphs, importFixture, openExportDialog } from './export-fixture'

const FIXTURE_FILE = path.join(import.meta.dirname, '..', '..', 'dist-harness', 'fixture.fjader')

test.skip(!existsSync(FIXTURE_FILE), 'needs the fixture: bun run build:harness')
test.use(desktop)

test('11, 13: the docx chunk loads only when the export starts, and the text is the manuscript', async ({
	page,
}) => {
	test.setTimeout(300_000)
	const expected = await importFixture(page)
	const requests: string[] = []
	const scripts: Promise<string>[] = []
	page.on('request', (request) => requests.push(request.url()))
	page.on('response', (response) => {
		if (response.request().resourceType() === 'script')
			scripts.push(response.text().catch(() => ''))
	})
	const dialog = await openExportDialog(page)
	await expect(dialog).toBeVisible()
	await expectNoA11yViolations(page)
	await expect(dialog.getByRole('textbox', { name: 'Byline' })).toBeVisible()
	// 13: nothing from the export is requested until it starts.
	expect(requests.filter((url) => /docx/i.test(url))).toEqual([])
	// Nor is any script loaded so far a copy of the library (its XML namespace is in its code).
	for (const body of await Promise.all(scripts)) {
		expect(body).not.toContain('schemas.openxmlformats.org/wordprocessingml/2006/main')
	}

	const downloading = page.waitForEvent('download', { timeout: 240_000 })
	await dialog.getByRole('button', { name: 'Export', exact: true }).click()
	const download = await downloading
	expect(requests.filter((url) => /docx/i.test(url)).length).toBeGreaterThan(0)
	expect(download.suggestedFilename()).toBe('The Test Project.docx')

	// 11: the paragraphs of the file, less what the export adds, are the manuscript's.
	const added = new Set(['', '#', 'END', 'The Test Project', 'about 300,000 words'])
	const body = (await docxParagraphs(download)).filter(
		(text) => !added.has(text) && !/^\tabout /.test(text) && !/^Chapter \d+$/.test(text),
	)
	const known = new Set(expected)
	expect(body.filter((text) => !known.has(text))).toEqual([])
	expect(body.length).toBe(expected.length)
	expect(body).toEqual(expected)
})

test('12: cancelling during the export saves nothing', async ({ page }) => {
	test.setTimeout(300_000)
	await importFixture(page)
	const dialog = await openExportDialog(page)
	let downloaded = false
	page.on('download', () => {
		downloaded = true
	})
	await dialog.getByRole('button', { name: 'Export', exact: true }).click()
	await expect(dialog.getByRole('progressbar')).toBeVisible()
	await dialog.getByRole('button', { name: 'Cancel' }).click()
	await expect(dialog).toBeHidden()
	// Long enough for a finished export to have been handed over.
	await page.waitForTimeout(5_000)
	expect(downloaded).toBe(false)
	await expect(page.locator('.fj-toasts')).not.toContainText('Exported')
})
