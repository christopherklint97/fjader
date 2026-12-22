// The editor on the project screen (docs/specs/05-editor-windowing.md): the DOM contract, the
// placeholder, paste (criterion 12) and axe with the fixture open (criterion 13). Screenshots of
// the phone layout go to tests/e2e/screens/ (uploaded by CI).
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { FIXTURE } from '../perf/fixture-shape'
import { expect, test } from '../persistent-context'
import { createProject } from './app'
import { expectNoA11yViolations } from './axe'

const SCREENS = path.resolve('tests/e2e/screens')
// In CI a missing fixture is a failure, not a skip.
const hasFixture = !!process.env.CI || existsSync(path.resolve('dist-harness/fixture.fjader'))

async function openFixtureInApp(page: Page) {
	await page.goto('./harness/editor.html')
	await page.waitForFunction(() => window.editor?.ready === true)
	await page.evaluate(() => window.editor.importFixture())
	await page.goto(`./#/p/${FIXTURE.projectId}`)
	await page.waitForFunction(() => performance.getEntriesByName('fjader:caret-ready').length > 0)
}

async function screenshot(page: Page, name: string) {
	mkdirSync(SCREENS, { recursive: true })
	const file = path.join(SCREENS, `${name}-${test.info().project.name}.png`)
	await page.screenshot({ path: file })
	await test.info().attach(name, { path: file, contentType: 'image/png' })
}

for (const scheme of ['light', 'dark'] as const) {
	test(`13: no axe violations with the fixture open, and the DOM contract (${scheme})`, async ({
		page,
	}) => {
		test.skip(!hasFixture, 'needs bun run build:harness')
		test.setTimeout(120_000)
		await page.emulateMedia({ colorScheme: scheme })
		await openFixtureInApp(page)

		const feed = page.getByRole('feed', { name: 'Manuscript' })
		await expect(feed).toBeVisible()
		const slot = feed.locator('.slot[data-scene-id="scene-1-1"]')
		await expect(slot).toHaveAttribute('role', 'article')
		await expect(slot).toHaveAttribute('tabindex', '-1')
		await expect(slot).toHaveAttribute('aria-label', 'Chapter 1, Scene 1.1, Scene 1 of 601')
		await expect(slot.locator('> *')).toHaveCount(1)
		const editor = slot.locator('> .ProseMirror')
		await expect(editor).toHaveAttribute('spellcheck', 'true')
		await expect(editor).toHaveAttribute('lang', 'en')
		await expect(feed.locator('h2.folder-title[data-node-id="chapter-1"]')).toHaveText('Chapter 1')
		// The caret is in the first scene, ready to type.
		await expect(editor).toBeFocused()

		// The text column: serif, at most 680 px wide with 16 px side padding.
		const column = await feed.locator('.fj-editor__column').evaluate((el) => {
			const style = getComputedStyle(el)
			return {
				maxWidth: style.maxWidth,
				padding: [style.paddingLeft, style.paddingRight],
			}
		})
		expect(column).toEqual({ maxWidth: '680px', padding: ['16px', '16px'] })

		await expectNoA11yViolations(page)
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
		)
		expect(overflow).toBeLessThanOrEqual(0)
		await screenshot(page, `fixture-${scheme}`)
	})
}

test('an empty scene shows "Empty scene" until it has focus', async ({ page }) => {
	await page.goto('./')
	await createProject(page, 'Placeholder')
	const editor = page.locator('.slot > .ProseMirror')
	const placeholder = () =>
		editor.evaluate((el) => {
			const line = el.querySelector('.placeholder')
			return line ? getComputedStyle(line, '::before').content : 'none'
		})
	// Opening puts the caret in the scene, so the placeholder is hidden.
	await expect(editor).toBeFocused()
	expect(await placeholder()).toBe('none')
	await editor.evaluate((el) => (el as HTMLElement).blur())
	await expect.poll(placeholder).toBe('"Empty scene"')
	await screenshot(page, 'empty-scene')
	await editor.click()
	await expect.poll(placeholder).toBe('none')
	await page.keyboard.type('It began with a letter.')
	await page.keyboard.press('Enter')
	await page.keyboard.type('Nobody had expected it.')
	await expect(editor.locator('p')).toHaveText([
		'It began with a letter.',
		'Nobody had expected it.',
	])
	await screenshot(page, 'typed')
})

test('12: pasting HTML from outside keeps only paragraphs of unmarked text', async ({ page }) => {
	await page.goto('./')
	await createProject(page, 'Paste')
	const editor = page.locator('.slot > .ProseMirror')
	await expect(editor).toBeFocused()
	await editor.evaluate((el) => {
		const html =
			'<table><tr><td>Cell one</td><td>Cell two</td></tr></table>' +
			'<p><img src="picture.png" alt="A picture">After the picture</p>' +
			'<p><a href="https://example.com/">A link</a> in a sentence</p>' +
			'<p><span data-prov="ai" data-gen="00000000-0000-4000-8000-000000000001">Claimed origin</span></p>'
		const data = new DataTransfer()
		data.setData('text/html', html)
		data.setData(
			'text/plain',
			'Cell one Cell two\nAfter the picture\nA link in a sentence\nClaimed origin',
		)
		el.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
		)
	})
	await expect(editor).toContainText('Claimed origin')
	const shape = await editor.evaluate((el) => ({
		blocks: [...el.children].map((c) => c.tagName),
		inline: el.querySelectorAll('*:not(p):not(br)').length,
		text: el.textContent ?? '',
	}))
	expect(new Set(shape.blocks)).toEqual(new Set(['P']))
	expect(shape.inline).toBe(0)
	for (const part of ['Cell one', 'Cell two', 'After the picture', 'A link in a sentence']) {
		expect(shape.text).toContain(part)
	}
})
