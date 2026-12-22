// The project screen (docs/specs/04-project-state.md): the second-tab notice, the save shortcut
// and its announcement, the sheets, the project menu, storage problems, and axe.
import { test as plain } from '@playwright/test'
import { expect, test } from '../persistent-context'
import { createProject, expectLibrary, expectProjectOpen, usesCommand, WAITING } from './app'
import { expectNoA11yViolations } from './axe'

for (const scheme of ['light', 'dark'] as const) {
	test(`15: the project screen has no axe violations (${scheme})`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: scheme })
		await page.goto('./')
		await createProject(page, 'Roman')
		await expectNoA11yViolations(page)
		// Nothing scrolls sideways on a phone.
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
		)
		expect(overflow).toBeLessThanOrEqual(0)
		// With the project menu open, too.
		await page.getByRole('button', { name: 'Project menu' }).click()
		await expect(page.getByRole('button', { name: 'Close project' })).toBeVisible()
		await expectNoA11yViolations(page)
	})
}

test('12: a second tab waits for the project and opens it when the first tab closes', async ({
	context,
	page,
}) => {
	await page.goto('./')
	await createProject(page, 'Shared')
	const second = await context.newPage()
	await second.goto(page.url())
	await expect(second.getByText(WAITING)).toBeVisible()
	await expectNoA11yViolations(second)
	await page.close()
	await expectProjectOpen(second, 'Shared')
})

test('the save shortcut flushes and announces "All changes saved" in the toast region', async ({
	page,
}) => {
	await page.goto('./')
	await createProject(page, 'Roman')
	// The region is a polite live region that is in the page before the message arrives, so that
	// screen readers announce the message when it is added.
	const region = page.locator('.fj-toasts')
	await expect(region).toHaveAttribute('role', 'status')
	await expect(region).toHaveAttribute('aria-live', 'polite')
	await expect(region).toBeEmpty()
	await page.keyboard.press((await usesCommand(page)) ? 'Meta+s' : 'Control+s')
	await expect(region).toContainText('All changes saved')
})

test('the scenes sheet takes focus, closes on Escape and gives focus back', async ({ page }) => {
	await page.goto('./')
	await createProject(page, 'Roman')
	const opener = page.getByRole('button', { name: 'Scenes' })
	const sheet = page.getByRole('dialog', { name: 'Scenes' })
	await opener.focus()
	await page.keyboard.press('Enter')
	await expect(sheet).toBeVisible()
	await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused()
	await page.keyboard.press('Escape')
	await expect(sheet).toBeHidden()
	await expect(opener).toBeFocused()
})

test('"Close project" returns to the library, and the next start opens the library', async ({
	page,
}) => {
	await page.goto('./')
	await createProject(page, 'Roman')
	await page.getByRole('button', { name: 'Project menu' }).click()
	await page.getByRole('button', { name: 'Close project' }).click()
	await expectLibrary(page)
	await expect(page.getByRole('button', { name: /^Roman/ })).toBeVisible()
	await page.goto('./')
	await expectLibrary(page)
	expect(page.url()).not.toContain('#/p/')
})

test('a project that does not exist shows a screen with the way back', async ({ page }) => {
	await page.goto('./#/p/no-such-project')
	await expect(
		page.getByRole('heading', { level: 2, name: 'This project does not exist' }),
	).toBeVisible()
	await expectNoA11yViolations(page)
	await page.getByRole('link', { name: 'Back to library' }).click()
	await expectLibrary(page)
})

plain('14: without OPFS the app shows the "cannot store projects" screen', async ({ page }) => {
	await page.addInitScript(() => {
		// Gone, as in a browser without OPFS.
		Reflect.deleteProperty(StorageManager.prototype, 'getDirectory')
	})
	await page.goto('./')
	const title = 'Fjäder cannot store projects in this browser'
	await expect(page.getByRole('heading', { level: 3, name: title })).toBeVisible()
	await expect(page.getByRole('button', { name: 'New project' })).toHaveCount(0)
	await expectNoA11yViolations(page)
	await page.evaluate(() => {
		location.hash = '#/p/any'
	})
	await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible()
	await expectNoA11yViolations(page)
})
