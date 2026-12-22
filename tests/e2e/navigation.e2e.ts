// Quick open, bookmarks and back and forward in the app (docs/specs/10-navigation.md, criteria 2,
// 4, 5, 7 and 9). Logic is covered by unit tests; these prove the wiring on the fixture.
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { FIXTURE } from '../perf/fixture-shape'
import { expect, test } from '../persistent-context'
import { desktop } from '../viewports'
import { createProject } from './app'
import { expectNoA11yViolations } from './axe'

const hasFixture = !!process.env.CI || existsSync(path.resolve('dist-harness/fixture.fjader'))

const caretReady = (page: Page) =>
	page.waitForFunction(() => performance.getEntriesByName('fjader:caret-ready').length > 0)

const sceneEditor = (page: Page, id: string): Locator =>
	page.locator(`.slot[data-scene-id="${id}"] .ProseMirror`)

async function openFixture(page: Page) {
	await page.goto('./harness/editor.html')
	await page.waitForFunction(() => window.editor?.ready === true)
	await page.evaluate(() => window.editor.importFixture())
	await page.goto(`./#/p/${FIXTURE.projectId}`)
	await caretReady(page)
}

/** Clicks into a scene and waits for the editor to report the caret (it does so after a short
 * delay), which is what the history, the recent scenes and bookmarks start from. */
async function placeCaret(page: Page, editor: Locator) {
	await editor.click()
	await page.waitForTimeout(600)
}

/** Opens quick open from the keyboard, types a title and chooses the top result with Enter. */
async function quickOpenTo(page: Page, title: string) {
	await page.keyboard.press('ControlOrMeta+k')
	const field = page.getByRole('combobox', { name: 'Go to a scene or folder' })
	await expect(field).toBeFocused()
	await field.fill(title)
	await expect(page.getByRole('option').first()).toContainText(title)
	await field.press('Enter')
	await expect(page.getByRole('dialog', { name: 'Quick open' })).toBeHidden()
}

test.describe('on a desktop', () => {
	test.use(desktop)

	test('2, 4, 5, 7, 9: quick open, bookmarks and back and forward on the fixture', async ({
		page,
	}) => {
		test.skip(!hasFixture, 'needs bun run build:harness')
		test.setTimeout(120_000)
		await openFixture(page)
		const first = sceneEditor(page, 'scene-1-1')
		await expect(first).toBeFocused()
		await placeCaret(page, first)
		await expect(page.getByRole('button', { name: 'Go back' })).toBeDisabled()

		// 3, 9: with an empty field the recent scenes are listed; no axe violations.
		await page.getByRole('button', { name: 'Quick open' }).click()
		await expect(page.getByRole('option')).toHaveText([/Scene 1\.1/])
		await expectNoA11yViolations(page)
		await page.keyboard.press('Escape')
		await expect(page.getByRole('dialog', { name: 'Quick open' })).toBeHidden()

		// 4, 5: a bookmark at the caret, kept across a reload.
		await page.keyboard.press('ControlOrMeta+d')
		await expect(page.locator('.fj-toasts')).toContainText('Bookmark added')
		await page.reload()
		await caretReady(page)
		await placeCaret(page, first)

		// 2: the exact title lists the scene first; Enter puts the caret at its start.
		await quickOpenTo(page, 'Scene 3.2')
		await expect(sceneEditor(page, 'scene-3-2')).toBeFocused()

		// 9, 4: the menu lists the bookmark (scene title and first words); choosing it goes there.
		await page.getByRole('button', { name: 'Bookmarks' }).click()
		const menu = page.locator('.fj-bm')
		await expect(menu.locator('.fj-bm__go')).toHaveCount(1)
		await expect(menu.locator('.fj-bm__name')).toHaveText('Scene 1.1')
		await expectNoA11yViolations(page)
		await menu.locator('.fj-bm__go').click()
		await expect(sceneEditor(page, 'scene-1-1')).toBeFocused()

		// 7: back to 3.2 and forward again; both buttons follow the history.
		await page.getByRole('button', { name: 'Go back' }).click()
		await expect(sceneEditor(page, 'scene-3-2')).toBeFocused()
		await page.getByRole('button', { name: 'Go forward' }).click()
		await expect(sceneEditor(page, 'scene-1-1')).toBeFocused()
		await expect(page.getByRole('button', { name: 'Go forward' })).toBeDisabled()
		// The editor reports the caret a moment after a jump; wait so that it has.
		await page.waitForTimeout(600)

		// 5: the shortcut a second time in the paragraph removes the bookmark.
		await page.keyboard.press('ControlOrMeta+d')
		await expect(page.locator('.fj-toasts')).toContainText('Bookmark removed')
		await page.getByRole('button', { name: 'Bookmarks' }).click()
		await expect(menu).toContainText('No bookmarks yet.')
	})
})

test('9: quick open and the top bar on a phone', async ({ page }) => {
	await page.goto('./')
	await createProject(page, 'Navigation')
	const bar = page.locator('.fj-topbar')
	// Back and forward stay in the top bar, which does not overflow the screen.
	await expect(bar.getByRole('button', { name: 'Go back' })).toBeDisabled()
	await expect(bar.getByRole('button', { name: 'Go forward' })).toBeDisabled()
	const width = page.viewportSize()?.width ?? 390
	for (const button of await bar.getByRole('button').all()) {
		const box = await button.boundingBox()
		const right = box ? box.x + box.width : 0
		const name = (await button.getAttribute('aria-label')) ?? (await button.textContent())
		expect(right, `right edge of "${name}"`).toBeLessThanOrEqual(width)
	}

	// There is no room for the bookmarks button: the project menu holds them.
	await expect(bar.getByRole('button', { name: 'Bookmarks' })).toHaveCount(0)
	await bar.getByRole('button', { name: 'Project menu' }).click()
	const menu = page.locator('.fj-menu:popover-open')
	await expect(menu.getByText('No bookmarks yet.')).toBeVisible()
	await expect(menu.getByRole('button', { name: 'Add bookmark here' })).toBeVisible()
	await expectNoA11yViolations(page)
	await page.keyboard.press('Escape')
	await expect(menu).toBeHidden()

	await bar.getByRole('button', { name: 'Quick open' }).click()
	const dialog = page.getByRole('dialog', { name: 'Quick open' })
	await expect(dialog).toBeVisible()
	await expect(page.getByRole('combobox', { name: 'Go to a scene or folder' })).toBeFocused()
	// A new project has one untitled scene, listed with its position.
	await page.getByRole('combobox').fill('untitled')
	await expect(page.getByRole('option')).toHaveText([/Untitled scene.*Scene 1/])
	const box = await dialog.boundingBox()
	expect(box?.width).toBeLessThanOrEqual(390)
	expect(box?.y).toBeLessThanOrEqual(1)
	await expectNoA11yViolations(page)
	await page.getByRole('combobox').press('Enter')
	await expect(dialog).toBeHidden()
	await expect(page.locator('.slot > .ProseMirror')).toBeFocused()
})
