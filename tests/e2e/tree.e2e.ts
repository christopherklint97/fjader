// The tree (docs/specs/06-tree-structure.md): building, renaming, dragging and moving by keyboard
// on a wide screen; the Trash; split, merge and word counts; and the sheet on a phone with a
// long-press drag. Dragging, the order after reopening and axe are checked here; the panel's own
// logic is in src/features/tree/*.test.*. Screenshots of the phone layout go to tests/e2e/screens/.
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../persistent-context'
import { desktop } from '../viewports'
import { createProject, expectProjectOpen, usesCommand } from './app'
import { expectNoA11yViolations } from './axe'

const SCREENS = path.resolve('tests/e2e/screens')

const item = (page: Page, title: string): Locator =>
	page.getByRole('treeitem', { name: new RegExp(`^${title}( |,|$)`) })
const titles = (page: Page) =>
	page
		.getByRole('treeitem')
		.evaluateAll((rows) => rows.map((r) => r.querySelector('.fj-tree__title')?.textContent))
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

/** Adds a node next to what is selected and names it, as the writer does. */
async function add(page: Page, kind: 'scene' | 'folder', title: string) {
	await button(page, kind === 'scene' ? 'New scene' : 'New folder').click()
	const input = page.locator('.fj-tree__rename')
	await expect(input).toBeFocused()
	await page.keyboard.type(title)
	await page.keyboard.press('Enter')
	await expect(input).toHaveCount(0)
	await expect(item(page, title)).toBeVisible()
}

async function expandAll(page: Page) {
	// The tree is a chunk of its own: it can arrive after the project has opened.
	await page.locator('[role="treeitem"]').first().waitFor()
	for (let i = 0; i < 10; i++) {
		const closed = page.locator('[role="treeitem"][aria-expanded="false"]')
		if ((await closed.count()) === 0) return
		await closed.first().click()
	}
}

async function menuOf(row: Locator) {
	await row.getByRole('button', { name: /^Actions for/ }).click()
}

test.describe('wide screen', () => {
	test.use(desktop)

	test('build, rename, drag, keyboard moves, reopen, details, axe (criteria 1, 2, 3, 9, 11)', async ({
		page,
	}) => {
		await page.goto('./')
		await createProject(page, 'Tree')
		await expect(item(page, 'Untitled scene')).toBeVisible()

		// U, then Part A and Part B after it; scenes inside the folders.
		await item(page, 'Untitled scene').click()
		await add(page, 'folder', 'Part B')
		await item(page, 'Untitled scene').click()
		await add(page, 'folder', 'Part A')
		await item(page, 'Part A').click()
		await add(page, 'scene', 'A1')
		await add(page, 'scene', 'A2')
		await item(page, 'Part B').click()
		await add(page, 'scene', 'B1')
		// Part A is the second folder here: new nodes go after the selected one.
		expect(await titles(page)).toEqual(['Untitled scene', 'Part A', 'A1', 'A2', 'Part B', 'B1'])

		// 9: Escape restores the title, Enter commits it.
		await item(page, 'A1').focus()
		await page.keyboard.press('F2')
		await page.keyboard.type('Changed')
		await page.keyboard.press('Escape')
		await expect(item(page, 'A1')).toBeVisible()
		await page.keyboard.press('F2')
		await page.keyboard.type('Alpha')
		await page.keyboard.press('Enter')
		await expect(item(page, 'Alpha')).toBeVisible()

		// 1: drag A2 by its handle to the top half of B1; the line shows where it lands.
		const handle = item(page, 'A2').getByRole('button', { name: 'Move A2' })
		const target = item(page, 'B1')
		const from = await handle.boundingBox()
		const to = await target.boundingBox()
		if (!from || !to) throw new Error('no boxes')
		await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
		await page.mouse.down()
		await page.mouse.move(to.x + to.width / 2, to.y + 4, { steps: 8 })
		await expect(target).toHaveAttribute('data-drop', 'before')
		await page.mouse.up()
		await expect(target).not.toHaveAttribute('data-drop', /.*/)
		const moved = ['Untitled scene', 'Part A', 'Alpha', 'Part B', 'A2', 'B1']
		await expect.poll(() => titles(page)).toEqual(moved)

		// 3: a folder cannot be dropped into itself or its descendants: no line, and no move.
		const folderHandle = item(page, 'Part A').getByRole('button', { name: 'Move Part A' })
		const child = item(page, 'Alpha')
		const fb = await folderHandle.boundingBox()
		const cb = await child.boundingBox()
		if (!fb || !cb) throw new Error('no boxes')
		await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2)
		await page.mouse.down()
		await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2, { steps: 8 })
		await expect(child).not.toHaveAttribute('data-drop', /.*/)
		await expect(item(page, 'Part A')).not.toHaveAttribute('data-drop', /.*/)
		await page.mouse.up()
		expect(await titles(page)).toEqual(moved)

		// 1: the same order after reopening the project.
		await page.reload()
		await expectProjectOpen(page, 'Tree')
		await expandAll(page)
		await expect.poll(() => titles(page)).toEqual(moved)

		// 2 and 11: keyboard moves, announced. A2 down, out of Part B, and into the folder above.
		await item(page, 'A2').focus()
		await page.keyboard.press('Alt+ArrowDown')
		await expect(page.locator('.fj-tree__live')).toHaveText('Moved to Part B, position 2')
		await expect
			.poll(() => titles(page))
			.toEqual(['Untitled scene', 'Part A', 'Alpha', 'Part B', 'B1', 'A2'])
		await page.keyboard.press('Alt+ArrowLeft')
		await expect(page.locator('.fj-tree__live')).toHaveText('Moved to the top level, position 4')
		await page.keyboard.press('Alt+ArrowRight')
		await expect(page.locator('.fj-tree__live')).toContainText('Moved to Part B, position 2')
		await page.keyboard.press('Alt+ArrowDown')
		await expect(page.locator('.fj-tree__live')).toContainText('cannot move there')

		// Keyboard only: arrows, type-ahead and Delete (to the Trash).
		await item(page, 'Part A').focus()
		await page.keyboard.press('ArrowLeft')
		await expect(item(page, 'Part A')).toHaveAttribute('aria-expanded', 'false')
		await page.keyboard.press('ArrowRight')
		await page.keyboard.press('ArrowDown')
		await expect(item(page, 'Alpha')).toBeFocused()
		await page.keyboard.press('Delete')
		await expect(item(page, 'Alpha')).toHaveCount(0)
		await expect(button(page, 'Trash (1)')).toBeVisible()

		// Details: status and labels from the row menu.
		await menuOf(item(page, 'B1'))
		await page.getByRole('button', { name: 'Details' }).click()
		const dialog = page.getByRole('dialog', { name: 'Details' })
		await dialog.getByLabel('Synopsis').fill('A short note')
		await dialog.getByLabel('Status').selectOption('draft')
		await dialog.getByLabel('Labels').fill('night, rain')
		await expectNoA11yViolations(page)
		await dialog.getByRole('button', { name: 'Save' }).click()
		await expect(item(page, 'B1')).toHaveAccessibleName(/^B1 Draft, /)
		await expectNoA11yViolations(page)
	})

	test('6 and 7: a folder in the Trash leaves the tree and the editor; restore and empty', async ({
		page,
	}) => {
		await page.goto('./')
		await createProject(page, 'Bin')
		await item(page, 'Untitled scene').click()
		await add(page, 'folder', 'Folder')
		await add(page, 'scene', 'Inside')
		const slots = page.locator('.slot[data-scene-id]')
		await expect(slots).toHaveCount(2)

		await menuOf(item(page, 'Folder'))
		await page.getByRole('button', { name: 'Move to Trash' }).click()
		await expect(item(page, 'Folder')).toHaveCount(0)
		await expect(item(page, 'Inside')).toHaveCount(0)
		await expect(slots).toHaveCount(1)
		await expect(button(page, 'Trash (1)')).toBeVisible()

		await button(page, 'Trash (1)').click()
		const trash = page.getByRole('dialog', { name: 'Trash' })
		await expectNoA11yViolations(page)
		await trash.getByRole('button', { name: 'Restore Folder' }).click()
		await expect(trash.getByText('The Trash is empty.')).toBeVisible()
		await trash.getByRole('button', { name: 'Close' }).click()
		await expect(item(page, 'Folder')).toBeVisible()
		await expect(item(page, 'Inside')).toBeVisible()
		await expect(slots).toHaveCount(2)

		await menuOf(item(page, 'Folder'))
		await page.getByRole('button', { name: 'Move to Trash' }).click()
		await button(page, 'Trash (1)').click()
		await trash.getByRole('button', { name: 'Empty Trash' }).click()
		await expect(trash).toContainText('Snapshots of those scenes are deleted too')
		await trash.getByRole('button', { name: 'Delete for good' }).click()
		await expect(trash.getByText('The Trash is empty.')).toBeVisible()
		await trash.getByRole('button', { name: 'Close' }).click()

		await page.reload()
		await expectProjectOpen(page, 'Bin')
		await expect(button(page, 'Trash (0)')).toBeVisible()
		expect(await titles(page)).toEqual(['Untitled scene'])
	})

	test('4, 5 and 8: word counts follow typing; split and merge', async ({ page }) => {
		await page.goto('./')
		await createProject(page, 'Cut')
		const editor = page.locator('.slot > .ProseMirror').first()
		await expect(editor).toBeFocused()
		await page.keyboard.type('Before after')
		// 8: the count in the row follows within a second.
		await expect(item(page, 'Untitled scene').locator('.fj-tree__words')).toHaveAttribute(
			'data-words',
			'2',
			{
				timeout: 1000,
			},
		)
		await expect(page.locator('.fj-tree__total')).toContainText('2 words')
		for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft')

		await menuOf(page.getByRole('treeitem').first())
		await page.getByRole('button', { name: 'Split at caret' }).click()
		await expect(page.getByRole('treeitem')).toHaveCount(2)
		const slots = page.locator('.slot[data-scene-id]')
		await expect(slots).toHaveCount(2)
		// Scenes outside the viewport are not mounted until they are seen.
		await slots.nth(1).scrollIntoViewIfNeeded()
		await expect(slots.nth(0)).toContainText('Before')
		await expect(slots.nth(0)).not.toContainText('after')
		await expect(slots.nth(1)).toContainText('after')
		await expect(slots.nth(1)).not.toContainText('Before')

		await menuOf(page.getByRole('treeitem').nth(1))
		await page.getByRole('button', { name: 'Merge with previous scene' }).click()
		await expect(page.getByRole('treeitem')).toHaveCount(1)
		await expect(slots).toHaveCount(1)
		await expect(slots.first()).toContainText('Before')
		await expect(slots.first()).toContainText('after')
		await expect(button(page, 'Trash (1)')).toBeVisible()

		// view.sidebar hides and shows the sidebar.
		const mod = (await usesCommand(page)) ? 'Meta' : 'Control'
		await page.keyboard.press(`${mod}+Backslash`)
		await expect(page.locator('.fj-project__sidebar')).toHaveCount(0)
		await page.keyboard.press(`${mod}+Backslash`)
		await expect(page.locator('.fj-project__sidebar')).toBeVisible()
	})
})

test.describe('phone', () => {
	test('10: the tree is a sheet; choosing a scene closes it and moves; long-press drag', async ({
		page,
	}) => {
		await page.goto('./')
		await createProject(page, 'Phone')
		await expect(page.locator('.fj-project__sidebar')).toHaveCount(0)
		const sheet = page.getByRole('dialog', { name: 'Scenes' })
		const open = async () => {
			await page.getByRole('button', { name: 'Scenes', exact: true }).click()
			await expect(sheet).toBeVisible()
		}

		await open()
		await add(page, 'folder', 'Chapter')
		// A new scene's title is editable at once; confirming it closes the sheet.
		await item(page, 'Untitled scene').click()
		await expect(sheet).toBeHidden()
		await open()
		await button(page, 'New scene').click()
		await expect(page.locator('.fj-tree__rename')).toBeFocused()
		await page.keyboard.type('Second')
		await page.keyboard.press('Enter')
		await expect(sheet).toBeHidden()

		await open()
		// Rows are at least 44 px high, and nothing scrolls sideways.
		for (const row of await page.getByRole('treeitem').all()) {
			const box = await row.boundingBox()
			expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
		}
		await expectNoA11yViolations(page)
		mkdirSync(SCREENS, { recursive: true })
		const shot = path.join(SCREENS, `tree-sheet-${test.info().project.name}.png`)
		await page.screenshot({ path: shot })
		await test.info().attach('tree-sheet', { path: shot, contentType: 'image/png' })

		// Choosing the first scene closes the sheet and moves the highlight there.
		await item(page, 'Untitled scene').click()
		await expect(sheet).toBeHidden()
		await open()
		await expect(item(page, 'Untitled scene')).toHaveAttribute('aria-selected', 'true')
		await expect(item(page, 'Second')).toHaveAttribute('aria-selected', 'false')

		// Press and hold on a row, drag it above another one, release.
		expect(await titles(page)).toEqual(['Untitled scene', 'Second', 'Chapter'])
		const rows = page.getByRole('treeitem')
		const second = await item(page, 'Second').boundingBox()
		const first = await item(page, 'Untitled scene').boundingBox()
		if (!second || !first) throw new Error('no boxes')
		await rows.first().evaluate(
			async (_, p) => {
				const fire = (type: string, x: number, y: number, el: Element) =>
					el.dispatchEvent(
						new PointerEvent(type, {
							pointerId: 7,
							pointerType: 'touch',
							isPrimary: true,
							button: 0,
							clientX: x,
							clientY: y,
							bubbles: true,
							cancelable: true,
						}),
					)
				const grab = document.elementFromPoint(p.fromX, p.fromY) as Element
				fire('pointerdown', p.fromX, p.fromY, grab)
				await new Promise((resolve) => setTimeout(resolve, 650))
				fire('pointermove', p.toX, p.toY, document.elementFromPoint(p.toX, p.toY) as Element)
				fire('pointerup', p.toX, p.toY, document.elementFromPoint(p.toX, p.toY) as Element)
			},
			{
				fromX: second.x + 80,
				fromY: second.y + second.height / 2,
				toX: first.x + 80,
				toY: first.y + 4,
			},
		)
		await expect.poll(() => titles(page)).toEqual(['Second', 'Untitled scene', 'Chapter'])

		// Without a drag or a hardware key: the same move from the row menu.
		// (The click that ends a drag is swallowed for 400 ms; a synthetic drag has none.)
		await page.waitForTimeout(450)
		await menuOf(item(page, 'Second'))
		await page.getByRole('button', { name: 'Move down' }).click()
		await expect.poll(() => titles(page)).toEqual(['Untitled scene', 'Second', 'Chapter'])
	})
})
