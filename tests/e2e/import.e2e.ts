// Import (docs/specs/15-import.md, "Acceptance criteria" 7 to 14), and hostile files. The unit
// tests cover the splitting rules and the reading; these run the dialog in both engines and read
// the result back from storage. The harness is built by `bun run build:harness`.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
	buildBombDocx,
	buildDocx,
	buildLongDocx,
	MIXED_ITEMS,
	MIXED_OPTIONS,
} from '../../src/features/import/test-fixtures'
import { expect, test } from '../persistent-context'
import { desktop } from '../viewports'
import { createProject, expectLibrary, expectProjectOpen, storedProjects } from './app'
import { expectNoA11yViolations } from './axe'
import {
	choose,
	docx,
	HARNESS_BUILT,
	type JsonNode,
	openPreview,
	paragraphsOf,
	readProjects,
	text,
} from './import-steps'

test.skip(!HARNESS_BUILT, 'needs the storage harness: bun run build:harness')
test.use(desktop)

const MARKDOWN = '# One\n\nText of one.\n\n## A section\n\nMore text.\n\n# Two\n\nThe end.\n'

test('7: a DOCX with italic, bold, a block quote, a page break and a footnote', async ({
	page,
}) => {
	await page.goto('./')
	await expectLibrary(page)
	const dialog = await openPreview(
		page,
		docx('mixed.docx', await buildDocx(MIXED_ITEMS, MIXED_OPTIONS)),
	)
	await expect(dialog.locator('.fj-import__summary')).toHaveText('2 chapters, 2 scenes, 21 words')
	// One warning, for the footnote.
	await expect(dialog.getByRole('listitem').filter({ hasText: 'left out' })).toHaveText([
		'Footnotes left out: 1',
	])
	await expect(dialog.locator('.fj-import__warnings li')).toHaveCount(1)
	await dialog.getByRole('button', { name: 'Create project' }).click()
	await expectProjectOpen(page, 'mixed')

	const [project] = await readProjects(page)
	expect(project?.title).toBe('mixed')
	expect(project?.changedSinceBackup).toBe(true)
	expect(project?.tree.map((n) => `${n.kind}:${n.title}`)).toEqual([
		'folder:The First Part',
		'scene:',
		'folder:Chapter 2',
		'scene:',
	])
	const scenes = project?.tree.filter((n) => n.kind === 'scene') ?? []
	const first = project?.docs[scenes[0]?.id ?? '']
	const marked = (node: JsonNode) => ({
		text: node.text,
		marks: (node.marks ?? []).map((m) => m.type),
	})
	expect(first?.content?.map((n) => n.type)).toEqual(['paragraph', 'paragraph', 'blockquote'])
	expect(first?.content?.[0]?.content?.map(marked)).toEqual([
		{ text: 'Plain words, ', marks: [] },
		{ text: 'slanted words', marks: ['em'] },
		{ text: ' and ', marks: [] },
		{ text: 'heavy words', marks: ['strong'] },
		{ text: '.', marks: [] },
	])
	expect(paragraphsOf(first)).toEqual([
		'Plain words, slanted words and heavy words.',
		'A line with a note in it.',
	])
	expect(first?.content?.[2]?.content?.[0]?.content?.[0]?.text).toBe('A quoted line.')
	expect(paragraphsOf(project?.docs[scenes[1]?.id ?? ''])).toEqual(['After the page break.'])
})

test('8: a Markdown file makes chapters of # and keeps ## as a heading', async ({ page }) => {
	await page.goto('./')
	await expectLibrary(page)
	const dialog = await openPreview(page, text('book.md', MARKDOWN, 'text/markdown'))
	await expect(dialog.locator('.fj-import__summary')).toHaveText('2 chapters, 2 scenes, 9 words')
	await expect(dialog.getByRole('list', { name: 'Chapters and scenes found' })).toBeVisible()
	await dialog.getByRole('button', { name: 'Create project' }).click()
	await expectProjectOpen(page, 'book')
	const [project] = await readProjects(page)
	expect(project?.tree.map((n) => `${n.kind}:${n.title}`)).toEqual([
		'folder:One',
		'scene:',
		'folder:Two',
		'scene:',
	])
	const scene = project?.docs[project.tree[1]?.id ?? '']
	expect(scene?.content?.map((n) => `${n.type}${n.attrs?.level ?? ''}`)).toEqual([
		'paragraph',
		'heading2',
		'paragraph',
	])
})

test('9: a plain-text file with Windows line endings and no empty lines is one paragraph per line', async ({
	page,
}) => {
	await page.goto('./')
	await expectLibrary(page)
	const dialog = await openPreview(
		page,
		text('notes.txt', 'alpha one\r\nbeta two\r\ngamma three\r\n'),
	)
	await expect(dialog.locator('.fj-import__summary')).toHaveText('1 scene, 6 words')
	await expect(dialog.getByRole('textbox', { name: 'Project name' })).toHaveValue('notes')
	await dialog.getByRole('textbox', { name: 'Project name' }).fill('My notes')
	await dialog.getByRole('button', { name: 'Create project' }).click()
	await expectProjectOpen(page, 'My notes')
	const [project] = await readProjects(page)
	expect(project?.tree).toHaveLength(1) // top-level scene, no folder; the empty first scene is gone
	expect(paragraphsOf(project?.docs[project.tree[0]?.id ?? ''])).toEqual([
		'alpha one',
		'beta two',
		'gamma three',
	])
})

test('10: a 300,000-word DOCX becomes a project with the same text', async ({ page }) => {
	test.setTimeout(420_000)
	const { bytes, paragraphs } = await buildLongDocx(300_000)
	await page.goto('./')
	await expectLibrary(page)
	const dialog = await openPreview(page, docx('long.docx', bytes), 240_000)
	await expect(dialog.locator('.fj-import__summary')).toContainText('300,000 words')
	await dialog.getByRole('button', { name: 'Create project' }).click()
	// Writing 300,000 words takes a while on a slow runner; the budget is measured in tests/perf.
	await expect(page.getByRole('heading', { level: 1, name: 'long' })).toBeVisible({
		timeout: 120_000,
	})
	await expectProjectOpen(page, 'long')
	const [project] = await readProjects(page)
	const stored = (project?.tree ?? [])
		.filter((n) => n.kind === 'scene')
		.flatMap((n) => paragraphsOf(project?.docs[n.id]))
	expect(stored.length).toBe(paragraphs.length)
	expect(stored).toEqual(paragraphs)
})

test('11: "Add to project" appends after the last top-level node and changes nothing else', async ({
	page,
}) => {
	await page.goto('./')
	await expectLibrary(page)
	await createProject(page, 'Host')
	const [before] = await readProjects(page)
	expect(before?.tree).toHaveLength(1)
	await page.goto(`./#/p/${before?.id}`)
	await expectProjectOpen(page, 'Host')
	await page.getByRole('button', { name: 'Project menu' }).click()
	await choose(
		page,
		page.getByRole('button', { name: 'Import into this project' }),
		text('more.md', MARKDOWN, 'text/markdown'),
	)
	const dialog = page.getByRole('dialog', { name: 'Import' })
	await expect(dialog.locator('.fj-import__summary')).toHaveText('2 chapters, 2 scenes, 9 words')
	await expect(dialog.getByRole('textbox', { name: 'Project name' })).toHaveCount(0)
	await dialog.getByRole('button', { name: 'Add to project' }).click()
	await expect(dialog).toBeHidden()
	await expect(page.locator('.fj-toasts')).toContainText('Added 2 chapters, 2 scenes, 9 words')

	const [after] = await readProjects(page)
	expect(after?.id).toBe(before?.id)
	expect(after?.tree.map((n) => `${n.kind}:${n.title}`)).toEqual([
		'scene:',
		'folder:One',
		'scene:',
		'folder:Two',
		'scene:',
	])
	// The scene that was there is as it was.
	expect(after?.tree[0]).toEqual(before?.tree[0])
	expect(after?.docs[before?.tree[0]?.id ?? '']).toEqual(before?.docs[before?.tree[0]?.id ?? ''])
	expect(after?.changedSinceBackup).toBe(true)
})

test('12: cancelling the preview creates nothing', async ({ page }) => {
	await page.goto('./')
	await expectLibrary(page)
	const before = await storedProjects(page)
	const dialog = await openPreview(page, text('book.md', MARKDOWN, 'text/markdown'))
	await dialog.getByRole('button', { name: 'Cancel' }).click()
	await expect(dialog).toBeHidden()
	await page.waitForTimeout(500)
	await expectLibrary(page)
	expect(await storedProjects(page)).toBe(before)
	await expect(page.getByText('No projects yet.')).toBeVisible()
})

test('13: mammoth and marked are not requested until an import starts', async ({ page }) => {
	const requests: string[] = []
	const scripts: Promise<string>[] = []
	page.on('request', (request) => requests.push(request.url()))
	page.on('response', (response) => {
		if (response.request().resourceType() === 'script') {
			scripts.push(response.text().catch(() => ''))
		}
	})
	await page.goto('./')
	await expectLibrary(page)
	const MAMMOTH = 'wordprocessingml/2006/main'
	const MARKED = 'github.com/markedjs/marked'
	const loaded = async (needle: string) =>
		(await Promise.all(scripts)).some((body) => body.includes(needle))
	expect(await loaded(MAMMOTH)).toBe(false)
	expect(await loaded(MARKED)).toBe(false)
	// Choosing the file starts the import: the dialog opens and reads it.
	const dialog = await openPreview(page, text('a.md', 'Hello\n', 'text/markdown'))
	expect(await loaded(MARKED)).toBe(true)
	expect(await loaded(MAMMOTH)).toBe(false) // a Markdown import does not need the DOCX reader
	await dialog.getByRole('button', { name: 'Cancel' }).click()
	await choose(
		page,
		page.getByRole('button', { name: 'Import', exact: true }),
		docx('a.docx', await buildDocx([{ runs: ['Hello'] }])),
	)
	await page.getByRole('dialog', { name: 'Import' }).locator('.fj-import__summary').waitFor()
	expect(await loaded(MAMMOTH)).toBe(true)
})

test.describe('the preview', () => {
	const BREAKS = '# One\n\nA a.\n\n***\n\nB b.\n\n***\n\nC c.\n\n# Two\n\nD d.\n\n* * *\n\nE e.\n'

	test('merging, the scene-break setting, and the labels of the controls', async ({ page }) => {
		await page.goto('./')
		await expectLibrary(page)
		const dialog = await openPreview(page, text('breaks.md', BREAKS, 'text/markdown'))
		const summary = dialog.locator('.fj-import__summary')
		await expect(summary).toHaveText('2 chapters, 5 scenes, 10 words')
		await expect(dialog.getByRole('listitem').filter({ hasText: 'A a.' }).first()).toBeVisible()

		// A scene boundary merges the scene into the one before it.
		const mergeScene = dialog.getByRole('button', {
			name: /Merge “Scene 2 \(\w+\)” into “Scene 1 \(\w+\)”/,
		})
		await expect(mergeScene).toHaveCount(2) // one in each chapter that has a second scene
		await mergeScene.first().click()
		await expect(summary).toHaveText('2 chapters, 4 scenes, 10 words')
		await expect(summary).toBeFocused()

		// A chapter boundary merges the chapter into the one before it, keeping its title as text.
		await dialog.getByRole('button', { name: 'Merge “Two” into “One”' }).click()
		await expect(summary).toHaveText('1 chapter, 3 scenes, 11 words')

		// "Keep as a break inside the scene" recomputes the list.
		await dialog.getByRole('radio', { name: 'Keep as a break inside the scene' }).check()
		await expect(summary).toHaveText('1 chapter, 1 scene, 11 words')
		await dialog.getByRole('radio', { name: 'Start a new scene' }).check()
		await expect(summary).toHaveText('1 chapter, 3 scenes, 11 words')
	})

	test('14: no axe violations, at the phone viewport and at 320 CSS px', async ({ page }) => {
		const { bytes } = await buildLongDocx(3_000)
		await page.goto('./')
		await expectLibrary(page)
		const dialog = await openPreview(page, docx('x.docx', bytes))
		await expectNoA11yViolations(page)
		await page.setViewportSize({ width: 320, height: 640 })
		await expectNoA11yViolations(page)
		const overflow = await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)
		expect(overflow).toBeLessThanOrEqual(0)
		await expect(dialog.getByRole('button', { name: 'Create project' })).toBeVisible()
	})
})

test.describe('hostile files', () => {
	const EVIL = 'http://127.0.0.1:9/evil'

	test('Markdown with scripts, handlers, javascript: links and remote images runs and fetches nothing', async ({
		page,
	}) => {
		const requested: string[] = []
		page.on('request', (request) => requested.push(request.url()))
		page.on('dialog', (dialog) => {
			throw new Error(`a script ran: ${dialog.message()}`)
		})
		const md = [
			`Hi<script>window.__pwned = 1; alert(1)</script><img src="${EVIL}/a.png" onerror="window.__pwned = 2"> <a href="javascript:window.__pwned = 3">there</a>`,
			`<svg onload="window.__pwned = 4"><image href="${EVIL}/b.png"/></svg>`,
			`<iframe src="${EVIL}/c.html" onload="window.__pwned = 5"></iframe>`,
			`![remote](${EVIL}/d.png) <link rel="stylesheet" href="${EVIL}/e.css"> <style>@import "${EVIL}/f.css"; p { background: url(${EVIL}/g.png) }</style>`,
			`<div style="background:url(${EVIL}/h.png)" onmouseover="window.__pwned = 6">hover</div>`,
			`<video src="${EVIL}/i.mp4" autoplay onerror="window.__pwned = 7"></video><audio src="${EVIL}/j.mp3" autoplay></audio>`,
			`${'<div>'.repeat(2_000)}deep${'</div>'.repeat(2_000)}`,
			`${'> '.repeat(300)}quoted`,
		].join('\n\n')
		await page.goto('./')
		await expectLibrary(page)
		const dialog = await openPreview(page, text('evil.md', md, 'text/markdown'))
		await expect(dialog.locator('.fj-import__summary')).toBeVisible()
		await page.mouse.move(100, 100)
		await page.waitForTimeout(1_000) // an image or frame that was going to load has by now
		expect(
			await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned),
		).toBeUndefined()
		expect(requested.filter((url) => url.startsWith(EVIL))).toEqual([])
		await expect(dialog.getByRole('listitem').filter({ hasText: 'Hi there' })).toHaveCount(1)
		await expect(dialog.getByText(/__pwned|alert\(1\)/)).toHaveCount(0)
		await dialog.getByRole('button', { name: 'Create project' }).click()
		await expectProjectOpen(page, 'evil')
		const [project] = await readProjects(page)
		const all = JSON.stringify(project?.docs)
		expect(all).not.toMatch(/__pwned|alert|javascript:|127\.0\.0\.1/)
		expect(all).toContain('Hi there')
	})

	test('a DOCX whose text looks like markup is text, and nothing runs', async ({ page }) => {
		page.on('dialog', (dialog) => {
			throw new Error(`a script ran: ${dialog.message()}`)
		})
		const bytes = await buildDocx([
			{ runs: ['<script>window.__pwned = 1</script><img src=x onerror="window.__pwned = 2">'] },
			{ runs: ['<a href="javascript:window.__pwned = 3">link</a>'] },
		])
		await page.goto('./')
		await expectLibrary(page)
		const dialog = await openPreview(page, docx('markup.docx', bytes))
		await dialog.getByRole('button', { name: 'Create project' }).click()
		await expectProjectOpen(page, 'markup')
		await page.waitForTimeout(500)
		expect(
			await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned),
		).toBeUndefined()
		const [project] = await readProjects(page)
		const scene = project?.docs[project.tree[0]?.id ?? '']
		expect(paragraphsOf(scene)).toEqual([
			'<script>window.__pwned = 1</script><img src=x onerror="window.__pwned = 2">',
			'<a href="javascript:window.__pwned = 3">link</a>',
		])
	})

	test('a DOCX that unpacks past the cap is refused with a message', async ({ page }) => {
		test.setTimeout(180_000)
		const bytes = await buildBombDocx(160 * 2 ** 20)
		expect(bytes.length).toBeLessThan(2 ** 20)
		await page.goto('./')
		await expectLibrary(page)
		const dialog = await openPreview(page, docx('bomb.docx', bytes), 120_000)
		await expect(dialog.getByRole('alert')).toHaveText('The file is too large once it is unpacked.')
		await expect(dialog.getByRole('button', { name: 'Create project' })).toBeDisabled()
		await dialog.getByRole('button', { name: 'Cancel' }).click()
		expect(await storedProjects(page)).toBe(0)
	})

	test('a file over 50 MB and a file of another type are refused', async ({ page }) => {
		await page.goto('./')
		await expectLibrary(page)
		const dir = mkdtempSync(path.join(tmpdir(), 'fjader-import-'))
		const big = path.join(dir, 'big.txt')
		writeFileSync(big, Buffer.alloc(51 * 2 ** 20, 'x'))
		const dialog = await openPreview(page, big, 60_000)
		await expect(dialog.getByRole('alert')).toHaveText('The file is larger than 50 MB.')
		rmSync(dir, { recursive: true, force: true })
		await dialog.getByRole('button', { name: 'Cancel' }).click()
		const other = await openPreview(page, text('book.rtf', '{\\rtf1 hello}', 'application/rtf'))
		await expect(other.getByRole('alert')).toHaveText(
			'Choose a .docx, .md, .markdown or .txt file.',
		)
	})
})
