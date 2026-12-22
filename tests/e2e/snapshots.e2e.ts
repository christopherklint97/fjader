// Snapshots in the app (docs/specs/11-snapshots.md, criteria 4, 5, 7, 10 and 11): take, change,
// compare, restore and undo in a new project on a phone, and the panel following the caret on the
// fixture on a desktop. Screenshots of the phone layout go to tests/e2e/screens/ (uploaded by CI).
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { FIXTURE } from '../perf/fixture-shape'
import { expect, test } from '../persistent-context'
import { desktop } from '../viewports'
import { createProject, usesCommand } from './app'
import { expectNoA11yViolations } from './axe'

const SCREENS = path.resolve('tests/e2e/screens')
const hasFixture = !!process.env.CI || existsSync(path.resolve('dist-harness/fixture.fjader'))

async function screenshot(page: Page, name: string) {
	mkdirSync(SCREENS, { recursive: true })
	const file = path.join(SCREENS, `${name}-${test.info().project.name}.png`)
	await page.screenshot({ path: file })
	await test.info().attach(name, { path: file, contentType: 'image/png' })
}

async function openSnapshots(page: Page) {
	await page.getByRole('button', { name: 'Project menu' }).click()
	await page.locator('.fj-menu__item', { hasText: 'Snapshots' }).click()
	return page.getByRole('dialog', { name: 'Snapshots' })
}

test('4, 5, 7, 11: take, compare, restore and undo on a phone', async ({ page }) => {
	await page.goto('./')
	await createProject(page, 'Snapshots')
	const editor = page.locator('.slot > .ProseMirror')
	await expect(editor).toBeFocused()
	await page.keyboard.type('First version of the scene.')
	await expect(editor).toHaveText('First version of the scene.')

	// Take a named snapshot from the panel.
	let sheet = await openSnapshots(page)
	await sheet.getByRole('textbox', { name: 'Name (optional)' }).fill('Draft')
	await sheet.getByRole('button', { name: 'Take snapshot' }).click()
	await expect(sheet.getByRole('list', { name: 'Snapshots of this scene' })).toContainText('Draft')
	await sheet.getByRole('button', { name: 'Close' }).click()

	// Change the scene, and mark its editor so that a rebuild would show.
	await editor.click()
	await page.keyboard.press('ControlOrMeta+End')
	await page.keyboard.type(' Then more was written.')
	await expect(editor).toHaveText('First version of the scene. Then more was written.')
	await editor.evaluate((el) => {
		;(el as unknown as { kept: boolean }).kept = true
	})

	// Compare: the added words are underlined, nothing collapses badly, the phone layout holds.
	sheet = await openSnapshots(page)
	await expectNoA11yViolations(page)
	await sheet.getByRole('button', { name: /^Compare Draft/ }).click()
	const compare = page.getByRole('dialog', { name: 'Compare: Draft' })
	await expect(compare.locator('ins')).toContainText('Then more was written.')
	await expect(compare.locator('del')).toHaveCount(0)
	const box = await compare.boundingBox()
	expect(box?.width).toBeLessThanOrEqual(390)
	expect(await compare.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
	await expectNoA11yViolations(page)
	await screenshot(page, 'snapshots-compare')

	// Restore, with confirmation.
	await compare.getByRole('button', { name: 'Restore this version' }).click()
	const confirm = page.getByRole('dialog', { name: 'Restore this version?' })
	await expectNoA11yViolations(page)
	await confirm.getByRole('button', { name: 'Restore' }).click()
	await expect(compare).toBeHidden()
	await expect(editor).toHaveText('First version of the scene.')
	// 7: the editor was not rebuilt.
	expect(await editor.evaluate((el) => (el as unknown as { kept?: boolean }).kept)).toBe(true)

	// 4: the "Before restore" snapshot holds the changed text.
	const list = sheet.getByRole('list', { name: 'Snapshots of this scene' })
	await expect(list).toContainText('Before restore')
	await sheet.getByRole('button', { name: /^Compare Before restore/ }).click()
	const before = page.getByRole('dialog', { name: 'Compare: Before restore' })
	await expect(before.locator('del')).toContainText('Then more was written.')
	await before.getByRole('button', { name: 'Close' }).click()
	await sheet.getByRole('button', { name: 'Close' }).click()

	// 5: one undo brings the changed text back.
	await editor.click()
	await page.keyboard.press((await usesCommand(page)) ? 'Meta+z' : 'Control+z')
	await expect(editor).toHaveText('First version of the scene. Then more was written.')
})

test.describe('on a desktop', () => {
	test.use(desktop)

	test('10, 11: the panel follows the caret from scene to scene', async ({ page }) => {
		test.skip(!hasFixture, 'needs bun run build:harness')
		test.setTimeout(120_000)
		await page.goto('./harness/editor.html')
		await page.waitForFunction(() => window.editor?.ready === true)
		await page.evaluate(() => window.editor.importFixture())
		await page.goto(`./#/p/${FIXTURE.projectId}`)
		await page.waitForFunction(() => performance.getEntriesByName('fjader:caret-ready').length > 0)

		await page.getByRole('button', { name: 'Project menu' }).click()
		await page.locator('.fj-menu__item', { hasText: 'Snapshots' }).click()
		const panel = page.getByRole('complementary', { name: 'Snapshots' })
		await expect(panel).toContainText('Scene: Scene 1.1')
		await expect(panel).toContainText('This scene has no snapshots yet.')
		await panel.getByRole('button', { name: 'Take snapshot' }).click()
		await expect(panel.getByRole('list', { name: 'Snapshots of this scene' })).toContainText(
			'Snapshot',
		)
		await expectNoA11yViolations(page)

		// The caret moves into the next scene: its snapshots show.
		await page.locator('.slot[data-scene-id="scene-1-2"] .ProseMirror').click()
		await expect(panel).toContainText('Scene: Scene 1.2')
		await expect(panel).toContainText('This scene has no snapshots yet.')
		await page.locator('.slot[data-scene-id="scene-1-1"] .ProseMirror').click()
		await expect(panel).toContainText('Scene: Scene 1.1')
		await expect(panel.getByRole('list', { name: 'Snapshots of this scene' })).toBeVisible()
	})
})
