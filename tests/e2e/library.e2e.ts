// The library screen (docs/specs/04-project-state.md): its empty state, rename and delete, the
// shared dialog behaviour, and axe in both colour schemes. The storage tests run in a persistent
// profile, the only kind in which WebKit offers OPFS.
import type { Page } from '@playwright/test'
import { expect, test } from '../persistent-context'
import { desktop } from '../viewports'
import { createProject, expectLibrary, expectProjectOpen } from './app'
import { expectNoA11yViolations } from './axe'

async function expectEmptyLibrary(page: Page) {
	await page.goto('./')
	await expect(page).toHaveTitle('Fjäder')
	await expect(page.getByRole('heading', { level: 1, name: 'Fjäder' })).toBeVisible()
	await expectLibrary(page)
	await expect(page.getByText('No projects yet.')).toBeVisible()
	await expectNoA11yViolations(page)
}

test('the library screen renders at the phone viewport with no axe violations', async ({
	page,
}) => {
	await expectEmptyLibrary(page)
	// Nothing scrolls sideways on a phone.
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	)
	expect(overflow).toBeLessThanOrEqual(0)
})

test.describe('desktop', () => {
	test.use(desktop)

	test('the library screen renders with no axe violations', async ({ page }) => {
		await expectEmptyLibrary(page)
	})
})

test('the dark scheme has no axe violations', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'dark' })
	await expectEmptyLibrary(page)
})

for (const scheme of ['light', 'dark'] as const) {
	test(`15: a library that lists projects has no axe violations (${scheme})`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: scheme })
		await page.goto('./')
		await createProject(page, 'Roman')
		await page.getByRole('link', { name: 'Library', exact: true }).click()
		await expectLibrary(page)
		await expect(page.getByRole('button', { name: /^Roman/ })).toBeVisible()
		await expectNoA11yViolations(page)
		// With the actions menu open, too.
		await page.getByRole('button', { name: 'Actions for Roman' }).click()
		await expect(page.getByRole('button', { name: 'Rename' })).toBeVisible()
		await expectNoA11yViolations(page)
	})
}

test('11: a created project opens at the next start; rename and delete work from the library', async ({
	context,
	page,
}) => {
	await page.goto('./')
	await createProject(page, 'Roman')
	const url = page.url()
	expect(url).toMatch(/#\/p\/[^/]+$/)
	await page.close()

	const again = await context.newPage()
	await again.goto('./')
	await expectProjectOpen(again, 'Roman')
	expect(again.url()).toBe(url)

	// Rename.
	await again.getByRole('link', { name: 'Library', exact: true }).click()
	await expectLibrary(again)
	const project = again.getByRole('button', { name: /^Roman/ })
	await expect(project).toContainText('0 words')
	await again.getByRole('button', { name: 'Actions for Roman' }).click()
	await again.getByRole('button', { name: 'Rename' }).click()
	const rename = again.getByRole('dialog', { name: 'Rename project' })
	await expect(rename.getByRole('textbox', { name: 'Title' })).toHaveValue('Roman')
	await rename.getByRole('textbox', { name: 'Title' }).fill('Novell')
	await rename.getByRole('button', { name: 'Rename' }).click()
	await expect(again.getByRole('button', { name: /^Novell/ })).toBeVisible()
	await expect(again.getByRole('button', { name: /^Roman/ })).toHaveCount(0)

	// The library is not a project: starting again with an explicit library route stays there.
	await again.reload()
	await expectLibrary(again)

	// Delete, after a confirmation that names the project.
	await again.getByRole('button', { name: 'Actions for Novell' }).click()
	await again.getByRole('button', { name: 'Delete' }).click()
	const confirm = again.getByRole('dialog', { name: 'Delete project' })
	await expect(confirm).toContainText('Delete “Novell” and everything in it?')
	await confirm.getByRole('button', { name: 'Delete for good' }).click()
	await expect(again.getByText('No projects yet.')).toBeVisible()

	// Nothing to reopen: a start without a route shows the library.
	await again.goto('./')
	await expect(again).toHaveURL(/\/(#\/?)?$/)
	await expectLibrary(again)
})

test('a dialog takes focus, gives it back when it closes, and closes on Escape', async ({
	page,
}) => {
	await page.goto('./')
	await expectLibrary(page)
	const opener = page.getByRole('button', { name: 'New project' })
	const dialog = page.getByRole('dialog', { name: 'New project' })

	await opener.focus()
	await page.keyboard.press('Enter')
	await expect(dialog).toBeVisible()
	await expect(dialog.getByRole('textbox', { name: 'Title' })).toBeFocused()
	await page.keyboard.press('Escape')
	await expect(dialog).toBeHidden()
	await expect(opener).toBeFocused()

	// The close button does the same.
	await opener.focus()
	await page.keyboard.press('Enter')
	await expect(dialog).toBeVisible()
	await dialog.getByRole('button', { name: 'Close' }).click()
	await expect(dialog).toBeHidden()
	await expect(opener).toBeFocused()
})

test('the page carries the build id, and /healthz reports the same one', async ({
	page,
	request,
}) => {
	await page.goto('./')
	const meta = await page.locator('meta[name="fjader-build"]').getAttribute('content')
	expect(meta).toMatch(/^([0-9a-f]{7}|dev)(-\d{8}T\d{6}Z)?$/)
	const health = await request.get('./healthz')
	expect(health.status()).toBe(200)
	expect(health.headers()['cache-control']).toBe('no-store')
	expect(await health.json()).toEqual({ ok: true, buildId: meta })
})

test('a missing asset is a 404, not the app shell', async ({ request }) => {
	const res = await request.get('./assets/missing.js')
	expect(res.status()).toBe(404)
	expect(await res.text()).not.toContain('id="root"')
})
