// Steps the DOCX export tests share: the test project in storage, its export, and the text of
// the exported file.
import { readFileSync } from 'node:fs'
import type { Download, Page } from '@playwright/test'
import JSZip from 'jszip'
import { FIXTURE } from '../perf/fixture-shape'

/** Imports the fixture (built by `bun run build:harness`) and returns its paragraphs in order. */
export async function importFixture(page: Page): Promise<string[]> {
	await page.goto('./harness/storage.html')
	await page.waitForFunction(() => window.harness?.ready === true)
	return page.evaluate(async (id) => {
		const h = window.harness
		const client = h.createStorageClient()
		await client.open({ projectId: id, importFrom: await h.fixture() })
		const paragraphs = await h.manuscriptParagraphs(client)
		await client.close()
		return paragraphs
	}, FIXTURE.projectId)
}

export async function openExportDialog(page: Page) {
	await page.goto(`./#/p/${FIXTURE.projectId}`)
	await page.getByRole('heading', { level: 1, name: FIXTURE.title }).waitFor()
	await page.getByRole('button', { name: 'Project menu' }).click()
	await page.getByRole('button', { name: 'Export manuscript' }).click()
	return page.getByRole('dialog', { name: 'Export manuscript' })
}

const unescapeXml = (s: string) =>
	s
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&')

/** The text of each paragraph of word/document.xml. */
export async function docxParagraphs(download: Download): Promise<string[]> {
	const zip = await JSZip.loadAsync(readFileSync(await download.path()))
	const xml = (await zip.file('word/document.xml')?.async('string')) ?? ''
	return (xml.match(/<w:p>[\s\S]*?<\/w:p>|<w:p\/>/g) ?? []).map((p) =>
		unescapeXml([...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('')),
	)
}
