// Quick open, bookmarks and back and forward in the app (docs/specs/10-navigation.md, criteria 2,
// 3, 4, 5, 7 and 9). Logic is covered by unit tests; these prove the wiring on the fixture, down
// to where the caret lands.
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

/** The caret as paragraph number and offset in it, or null when it is not in that scene. */
function caret(page: Page, sceneId: string) {
	return page.evaluate((id) => {
		const root = document.querySelector(`.slot[data-scene-id="${id}"] .ProseMirror`)
		const selection = getSelection()
		const node = selection?.anchorNode
		if (!root || !selection || !node || !root.contains(node)) return null
		const paragraph = [...root.children].findIndex((child) => child.contains(node))
		const range = document.createRange()
		range.selectNodeContents(root.children[paragraph] as Element)
		range.setEnd(node, selection.anchorOffset)
		return { paragraph, offset: range.toString().length }
	}, sceneId)
}

async function openFixture(page: Page) {
	await page.goto('./harness/editor.html')
	await page.waitForFunction(() => window.editor?.ready === true)
	await page.evaluate(() => window.editor.importFixture())
	await page.goto(`./#/p/${FIXTURE.projectId}`)
	await caretReady(page)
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

	test('2-5, 7, 9: quick open, bookmarks and back and forward on the fixture', async ({ page }) => {
		test.skip(!hasFixture, 'needs bun run build:harness')
		test.setTimeout(120_000)
		await openFixture(page)
		const first = sceneEditor(page, 'scene-1-1')
		await expect(first).toBeFocused()
		await expect(page.getByRole('button', { name: 'Go back' })).toBeDisabled()

		// 4: a bookmark added the moment after the caret was placed lands in that paragraph (the
		// editor's delayed caret report is sent before a shortcut reads it).
		await first.locator('p').nth(1).click()
		await page.keyboard.press('End')
		await page.keyboard.press('ControlOrMeta+d')
		await expect(page.locator('.fj-toasts')).toContainText('Bookmark added')
		await page.reload()
		await caretReady(page)

		// Where the writer is in scene 1.1 now; back must return here.
		await first.locator('p').nth(1).click()
		await page.keyboard.press('End')
		await page.waitForTimeout(600)
		const spot = await caret(page, 'scene-1-1')
		expect(spot?.paragraph).toBe(1)
		expect(spot?.offset).toBeGreaterThan(0)

		// 3, 9: with an empty field the recent scenes are listed; no axe violations.
		await page.getByRole('button', { name: 'Quick open' }).click()
		await expect(page.getByRole('option')).toHaveText([/Scene 1\.1/])
		await expectNoA11yViolations(page)
		await page.keyboard.press('Escape')
		await expect(page.getByRole('dialog', { name: 'Quick open' })).toBeHidden()

		// 2: the exact title lists the scene first; Enter puts the caret at its start.
		await quickOpenTo(page, 'Scene 3.2')
		await expect(sceneEditor(page, 'scene-3-2')).toBeFocused()
		await expect.poll(() => caret(page, 'scene-3-2')).toEqual({ paragraph: 0, offset: 0 })

		// 7: back puts the caret where it was in scene 1.1; forward returns to 3.2.
		await page.getByRole('button', { name: 'Go back' }).click()
		await expect.poll(() => caret(page, 'scene-1-1')).toEqual(spot)
		await page.getByRole('button', { name: 'Go forward' }).click()
		await expect.poll(() => caret(page, 'scene-3-2')).toEqual({ paragraph: 0, offset: 0 })

		// 9, 4: the menu lists the bookmark (scene title and first words), rename works from the
		// keyboard, and choosing it puts the caret at the start of the bookmarked paragraph.
		await page.getByRole('button', { name: 'Bookmarks' }).click()
		const menu = page.locator('.fj-bm')
		await expect(menu.locator('.fj-bm__go')).toHaveCount(1)
		await expect(menu.locator('.fj-bm__name')).toHaveText('Scene 1.1')
		await expectNoA11yViolations(page)
		await menu.getByRole('button', { name: /^Rename bookmark/ }).focus()
		await page.keyboard.press('Enter')
		const field = menu.getByRole('textbox', { name: 'Name for this bookmark' })
		await expect(field).toBeFocused()
		await expectNoA11yViolations(page)
		await field.fill('Turning point')
		await page.keyboard.press('Enter')
		await expect(menu.locator('.fj-bm__name')).toHaveText('Turning point')
		await menu.locator('.fj-bm__go').click()
		await expect(sceneEditor(page, 'scene-1-1')).toBeFocused()
		await expect.poll(() => caret(page, 'scene-1-1')).toEqual({ paragraph: 1, offset: 0 })

		// 5: the shortcut a second time in the paragraph removes the bookmark. (Back and forward
		// first, then a pause: the editor reports the caret a moment after a jump.)
		await page.getByRole('button', { name: 'Go back' }).click()
		await expect(sceneEditor(page, 'scene-3-2')).toBeFocused()
		await page.getByRole('button', { name: 'Go forward' }).click()
		await expect.poll(() => caret(page, 'scene-1-1')).toEqual({ paragraph: 1, offset: 0 })
		await expect(page.getByRole('button', { name: 'Go forward' })).toBeDisabled()
		await page.waitForTimeout(600)
		await page.keyboard.press('ControlOrMeta+d')
		await expect(page.locator('.fj-toasts')).toContainText('Bookmark removed')
		await page.getByRole('button', { name: 'Bookmarks' }).click()
		await expect(menu).toContainText('No bookmarks yet.')
		await page.keyboard.press('Escape')

		// Delete from the menu, by keyboard.
		await page.keyboard.press('ControlOrMeta+d')
		await expect(page.locator('.fj-toasts')).toContainText('Bookmark added')
		await page.getByRole('button', { name: 'Bookmarks' }).click()
		await expect(menu.locator('.fj-bm__go')).toHaveCount(1)
		await menu.getByRole('button', { name: /^Delete bookmark/ }).focus()
		await page.keyboard.press('Enter')
		await expect(menu).toContainText('No bookmarks yet.')
	})
})

test('9: quick open and the top bar on a phone', async ({ page }) => {
	await page.goto('./')
	await createProject(page, 'Navigation')
	const bar = page.locator('.fj-topbar')
	// Back, forward, quick open and bookmarks are in the top bar, each a 44 px touch target, and
	// nothing runs off the screen.
	const width = page.viewportSize()?.width ?? 390
	for (const name of ['Go back', 'Go forward', 'Quick open', 'Bookmarks', 'Project menu']) {
		const button = bar.getByRole('button', { name })
		await expect(button).toBeVisible()
		const box = await button.boundingBox()
		expect(box?.width, `${name} width`).toBeGreaterThanOrEqual(44)
		expect(box?.height, `${name} height`).toBeGreaterThanOrEqual(44)
		expect((box?.x ?? 0) + (box?.width ?? 0), `${name} right edge`).toBeLessThanOrEqual(width)
	}
	await expect(bar.getByRole('button', { name: 'Go back' })).toBeDisabled()
	await expect(bar.getByRole('button', { name: 'Go forward' })).toBeDisabled()
	await expect(page.getByRole('heading', { level: 1, name: 'Navigation' })).toBeVisible()

	await bar.getByRole('button', { name: 'Bookmarks' }).click()
	await expect(page.locator('.fj-bm')).toContainText('No bookmarks yet.')
	await expectNoA11yViolations(page)
	await page.keyboard.press('Escape')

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
