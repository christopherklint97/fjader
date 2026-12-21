import { expect, type Page, test } from '@playwright/test'
import { desktop } from '../viewports'
import { expectNoA11yViolations } from './axe'

async function expectLibrary(page: Page) {
	await page.goto('./')
	await expect(page).toHaveTitle('Fjäder')
	await expect(page.getByRole('heading', { level: 1, name: 'Fjäder' })).toBeVisible()
	await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible()
	await expect(page.getByText('No projects yet.')).toBeVisible()
	await expectNoA11yViolations(page)
}

test('the library screen renders at the phone viewport with no axe violations', async ({
	page,
}) => {
	await expectLibrary(page)
	// Nothing scrolls sideways on a phone.
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
	)
	expect(overflow).toBeLessThanOrEqual(0)
})

test.describe('desktop', () => {
	test.use(desktop)

	test('the library screen renders with no axe violations', async ({ page }) => {
		await expectLibrary(page)
	})
})

test('the dark scheme has no axe violations', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'dark' })
	await expectLibrary(page)
})

test('a project route shows the project placeholder', async ({ page }) => {
	await page.goto('./#/p/demo')
	await expect(page.getByRole('heading', { level: 2, name: 'Project' })).toBeVisible()
	await page.getByRole('link', { name: 'Fjäder' }).click()
	await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible()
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
