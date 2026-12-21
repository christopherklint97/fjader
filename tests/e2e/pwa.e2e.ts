// The installable app and the files the host serves for it (docs/specs/02-pwa-updates.md).
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect, test } from '@playwright/test'

const ROOT = path.join(import.meta.dirname, '..', '..')

test('the manifest names the app, runs standalone and has its icons', async ({ page, request }) => {
	await page.goto('./')
	const href = await page.locator('link[rel="manifest"]').getAttribute('href')
	expect(href).toBeTruthy()
	const manifestUrl = new URL(href ?? '', page.url())
	const response = await request.get(manifestUrl.href)
	expect(response.status()).toBe(200)
	expect(response.headers()['content-type']).toContain('application/manifest+json')
	const manifest = await response.json()
	expect(manifest).toMatchObject({
		name: 'Fjäder',
		short_name: 'Fjäder',
		display: 'standalone',
		start_url: './',
		scope: './',
	})
	const icons = manifest.icons as { src: string; sizes: string; purpose: string; type: string }[]
	expect(icons.map((icon) => `${icon.sizes} ${icon.purpose}`)).toEqual(
		expect.arrayContaining(['192x192 any', '512x512 any', '512x512 maskable']),
	)
	for (const icon of icons) {
		const file = await request.get(new URL(icon.src, manifestUrl).href)
		expect(file.status(), icon.src).toBe(200)
		expect(file.headers()['content-type'], icon.src).toBe(icon.type)
	}
	const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
	expect((await request.get(new URL(touch ?? '', page.url()).href)).status()).toBe(200)
	// The theme colour follows the colour scheme.
	const themes = await page
		.locator('meta[name="theme-color"]')
		.evaluateAll((metas) => metas.map((meta) => meta.getAttribute('media')))
	expect(themes).toEqual(['(prefers-color-scheme: light)', '(prefers-color-scheme: dark)'])
})

test('no update notice shows without a new build', async ({ page }) => {
	await page.goto('./')
	await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible()
	await expect(page.getByText('A new version is ready')).toHaveCount(0)
})

test.describe('Chromium', () => {
	test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium checks')

	test('12. the browser finds the app installable', async ({ page }) => {
		await page.goto('./')
		await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
		const cdp = await page.context().newCDPSession(page)
		const manifest = await cdp.send('Page.getAppManifest')
		expect(manifest.errors).toEqual([])
		const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
		expect(installabilityErrors).toEqual([])
	})

	test('scripts/check-deploy.ts passes against the build, with no skipped check but .wasm', async ({
		baseURL,
	}) => {
		let output: string
		try {
			output = execFileSync('bun', ['scripts/check-deploy.ts', '--dist', 'dist', baseURL ?? ''], {
				cwd: ROOT,
				encoding: 'utf8',
			})
		} catch (error) {
			throw new Error(`check-deploy failed:\n${(error as { stdout?: string }).stdout ?? error}`)
		}
		const skipped = output.split('\n').filter((line) => line.startsWith('skip'))
		expect(skipped.filter((line) => !line.includes('.wasm'))).toEqual([])
		expect(output).toMatch(/all \d+ precached files answer 200/)
	})
})
