// The offline start and the update flow, against a test server that switches between two builds
// (docs/specs/02-pwa-updates.md, acceptance criteria 1 to 10). Every test checks that no document
// ran with a script or stylesheet of another build.
import type { Page } from '@playwright/test'
import { expectNoA11yViolations } from './axe'
import {
	cacheNames,
	checkForUpdate,
	controlled,
	type Documents,
	expect,
	expectDocumentOf,
	haveBuilds,
	hide,
	type TestServer,
	test,
} from './update/fixtures'

const PROJECT = '#/p/demo'
const NOTICE = 'A new version is ready'

test.skip(
	!haveBuilds && !process.env.CI,
	'needs dist/ and dist-b/: bun run build, then FJADER_BUILD_ID=<other id> bun run build:second',
)

test.afterEach(async ({ documents, server }, testInfo) => {
	if (testInfo.status !== 'skipped') documents.expectConsistent(server)
})

/** Opens the app, and skips the test in a browser build without service workers. */
async function open(page: Page, url: string) {
	await page.goto(url)
	const supported = await page.evaluate(() => 'serviceWorker' in navigator)
	test.skip(!supported, 'this browser build has no service workers')
}

/** Opens the app on build A and waits until A's worker controls the page. */
async function openOnA(page: Page, server: TestServer, documents: Documents, hash = '') {
	await open(page, server.url + hash)
	await controlled(page)
	await expectDocumentOf(documents, server.a.id, page)
}

/** Switches the server to B and waits until B is installed and waiting. */
async function installB(page: Page, server: TestServer) {
	await server.switchTo('b')
	await checkForUpdate(page)
	await page.waitForFunction(
		async () => (await navigator.serviceWorker.getRegistration())?.waiting != null,
		undefined,
		{ timeout: 15_000 },
	)
}

test('1. after one online visit the app starts with the network off, without a request', async ({
	page,
	context,
	server,
	documents,
}) => {
	await openOnA(page, server, documents)
	await server.resetRequests()
	const failed: string[] = []
	const network: string[] = []
	// The page's update check (a fetch of sw.js by the browser, which WebKit reports as the page's
	// request) runs after the start and is allowed to fail offline; nothing else may need the network.
	const updateCheck = (url: string) => new URL(url).pathname === '/sw.js'
	page.on('requestfailed', (request) => {
		if (!updateCheck(request.url())) failed.push(request.url())
	})
	page.on('response', (response) => {
		if (!response.fromServiceWorker() && !updateCheck(response.url())) network.push(response.url())
	})
	await context.setOffline(true)
	await page.reload()
	await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible()
	expect(documents.builds(page)).toEqual([server.a.id, server.a.id])
	expect(failed).toEqual([])
	expect(network).toEqual([])
	// Nothing reached the server (the browser's own update check of sw.js aside).
	expect((await server.requests()).filter((p) => !p.startsWith('/sw.js'))).toEqual([])
})

test('2 and 3. with a project open, B waits behind the notice; hiding the page applies it', async ({
	page,
	server,
	documents,
}) => {
	test.setTimeout(90_000)
	await openOnA(page, server, documents, PROJECT)
	const mainTop = async () => (await page.locator('main').boundingBox())?.y
	const before = await mainTop()
	await installB(page, server)
	const notice = page.getByRole('status').filter({ hasText: NOTICE })
	await expect(notice).toBeVisible()
	// The notice neither covers nor moves the content.
	expect(await mainTop()).toBe(before)
	await expect(page.getByRole('button', { name: 'Update now' })).toBeVisible()
	// The notice does not take focus and passes axe.
	expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
	await expectNoA11yViolations(page)
	// No reload for 30 seconds.
	await page.waitForTimeout(30_000)
	expect(documents.builds(page)).toEqual([server.a.id])
	await hide(page)
	await expectDocumentOf(documents, server.b.id, page)
	expect(documents.builds(page)).toEqual([server.a.id, server.b.id])
	await expect.poll(() => cacheNames(page)).toEqual([`fjader-${server.b.id}`])
})

test('3. "Update now" reloads onto B and leaves only B\'s cache', async ({
	page,
	server,
	documents,
}) => {
	await openOnA(page, server, documents, PROJECT)
	await installB(page, server)
	await page.getByRole('button', { name: 'Update now' }).click()
	await expectDocumentOf(documents, server.b.id, page)
	expect(documents.builds(page)).toEqual([server.a.id, server.b.id])
	// Still on the project screen (the project does not exist, so it shows why, with the way back).
	await expect(page.getByRole('link', { name: 'Library', exact: true })).toBeVisible()
	await expect.poll(() => cacheNames(page)).toEqual([`fjader-${server.b.id}`])
})

test('4. with the app closed, a new build is running by the second opening', async ({
	page,
	context,
	server,
	documents,
}) => {
	await openOnA(page, server, documents)
	await page.close()
	await server.switchTo('b')
	const first = await context.newPage()
	await first.goto(server.url)
	// Give the first opening time to find B (it may already reload onto it).
	await first.waitForTimeout(3000)
	await first.close()
	const second = await context.newPage()
	await second.goto(server.url)
	await expectDocumentOf(documents, server.b.id, second)
	const builds = documents.builds()
	expect(builds.every((id) => id === server.a.id || id === server.b.id)).toBe(true)
	expect(builds.at(-1)).toBe(server.b.id)
})

for (const [n, what, fault] of [
	['5', 'one file of B is a 404', '404'],
	['6', "B's index.html is answered with A's", 'index-a'],
	['7', 'a missing file of B is answered with the app shell', 'shell'],
] as const) {
	test(`${n}. when ${what}, B never activates and the page stays on A`, async ({
		page,
		server,
		documents,
	}) => {
		// No project open: a B that installed would be applied at once.
		await openOnA(page, server, documents)
		const at = fault === 'index-a' ? '/index.html' : server.b.entry
		await server.fault(at, fault)
		await server.switchTo('b')
		await server.resetRequests()
		await checkForUpdate(page)
		await expect
			.poll(() => server.requests(), { timeout: 15_000 })
			.toContainEqual(expect.stringMatching(new RegExp(`^${at.replace(/[.]/g, '\\.')}`)))
		// The install has failed: nothing waits, A still controls, no cache for B.
		await page.waitForFunction(async () => {
			const registration = await navigator.serviceWorker.getRegistration()
			return registration?.installing == null && registration?.waiting == null
		})
		await page.waitForTimeout(2000)
		expect(documents.builds(page)).toEqual([server.a.id])
		expect(await cacheNames(page)).toEqual([`fjader-${server.a.id}`])
		// Repaired: the next check installs B, which is applied at once (no project open).
		await server.clearFaults()
		await checkForUpdate(page)
		await expectDocumentOf(documents, server.b.id, page, 15_000)
		await expect.poll(() => cacheNames(page)).toEqual([`fjader-${server.b.id}`])
	})
}

test.describe('two windows', () => {
	test('8. applying the update in one reloads the other onto B within 5 seconds', async ({
		page,
		context,
		server,
		documents,
	}) => {
		await openOnA(page, server, documents, PROJECT)
		const other = await context.newPage()
		await other.goto(server.url + PROJECT)
		await controlled(other)
		await installB(page, server)
		const applied = Date.now()
		await page.getByRole('button', { name: 'Update now' }).click()
		await expectDocumentOf(documents, server.b.id, page)
		await expectDocumentOf(documents, server.b.id, other, 6000)
		const reloadedAt = documents.docs.find((d) => d.page === other && d.build === server.b.id)?.at
		expect((reloadedAt ?? Number.POSITIVE_INFINITY) - applied).toBeLessThan(5000)
		expect(documents.builds(other)).toEqual([server.a.id, server.b.id])
	})

	test('8. the other window does not reload while the writer types, and loses nothing', async ({
		page,
		context,
		server,
		documents,
	}) => {
		test.setTimeout(60_000)
		await openOnA(page, server, documents, PROJECT)
		const other = await context.newPage()
		await other.goto(server.url + PROJECT)
		await controlled(other)
		// A stand-in for the editor and its storage: the text is saved only by a beforeReload
		// callback, which takes a while, as a real flush does. sessionStorage survives the reload,
		// so a key lost to the reload, or a reload that does not wait for the save, would show.
		await other.evaluate(() => {
			const box = document.createElement('textarea')
			box.setAttribute('aria-label', 'Text')
			const app = (
				window as unknown as {
					__fjader: { beforeReload: (fn: () => Promise<void>) => () => void }
				}
			).__fjader
			app.beforeReload(async () => {
				await new Promise((resolve) => setTimeout(resolve, 200))
				sessionStorage.setItem('typed', box.value)
			})
			document.querySelector('main')?.append(box)
			box.focus()
		})
		await installB(page, server)
		// Keys arrive less than two seconds apart for eight seconds, starting before the update is
		// applied in the first window: no reload meanwhile.
		let typed = ''
		let lastKey = 0
		const typing = (async () => {
			const until = Date.now() + 8000
			while (Date.now() < until) {
				await other.keyboard.type('a')
				typed += 'a'
				lastKey = Date.now()
				await other.waitForTimeout(700)
			}
		})()
		await other.waitForTimeout(500)
		await page.getByRole('button', { name: 'Update now' }).click()
		await expectDocumentOf(documents, server.b.id, page)
		await typing
		expect(documents.builds(other)).toEqual([server.a.id])
		await expectDocumentOf(documents, server.b.id, other, 5000)
		const reloadedAt = documents.docs.find((d) => d.page === other && d.build === server.b.id)?.at
		expect((reloadedAt ?? Number.POSITIVE_INFINITY) - lastKey).toBeLessThan(3000)
		expect(await other.evaluate(() => sessionStorage.getItem('typed'))).toBe(typed)
	})
})

test('9. a first visit whose worker installs a newer build reloads onto it before a project opens', async ({
	page,
	server,
	documents,
}) => {
	await server.switchOnServiceWorker()
	await open(page, server.url)
	await expectDocumentOf(documents, server.b.id, page)
	expect(documents.builds(page)).toEqual([server.a.id, server.b.id])
	await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible()
})

test.describe('without a service worker', () => {
	test.use({ serviceWorkers: 'block' })

	/** Loads of the document, counted at the server: a load that fails may reload before its
	 * DOMContentLoaded, so the in-page record can miss it. */
	const loadsOf = (server: TestServer) => async () =>
		(await server.requests()).filter((p) => p === '/').length

	/** Adds a script that fails to load to the page. */
	const failScript = (page: Page) =>
		page.evaluate(() => {
			const script = document.createElement('script')
			script.src = `./assets/missing-${Date.now()}.js`
			document.head.append(script)
		})

	test('10. a script that fails to load reloads the page once, and not again within 30 seconds', async ({
		page,
		server,
	}) => {
		test.setTimeout(90_000)
		await server.fault(server.a.entry, '404')
		await page.goto(server.url)
		const loads = loadsOf(server)
		await expect.poll(loads).toBe(2)
		// Read once the second document is in place (waitForFunction outlasts the navigation).
		await page.waitForLoadState('load')
		const guard = Number(
			await (
				await page.waitForFunction(() => sessionStorage.getItem('fjader-recovery'))
			).jsonValue(),
		)
		expect(guard).toBeGreaterThan(0)
		// More failures within the 30 seconds: no reload.
		for (const at of [5_000, 27_000]) {
			await page.waitForTimeout(Math.max(0, guard + at - Date.now()))
			await failScript(page)
			await page.waitForTimeout(1000)
			expect(await loads()).toBe(2)
		}
		// After them, a failure reloads again.
		await page.waitForTimeout(Math.max(0, guard + 31_000 - Date.now()))
		await failScript(page)
		await expect.poll(loads).toBe(3)
	})

	/** Imports a chunk that does not exist the way a lazy import in a Vite build does: through
	 * Vite's preload helper, which reports the failure as a `vite:preloadError` event on window
	 * and rethrows it unless the event is cancelled (vite/dist/node/chunks/node.js,
	 * handlePreloadError). Playwright's WebKit fires no unhandledrejection for the rethrown error,
	 * so the event is what the recovery script relies on there. */
	const failChunk = (page: Page) =>
		page.evaluate(() => {
			const url = new URL(`./assets/missing-chunk-${Date.now()}.js`, location.href).href
			void import(/* @vite-ignore */ url).catch((error: unknown) => {
				const event = new Event('vite:preloadError', { cancelable: true })
				Object.assign(event, { payload: error })
				window.dispatchEvent(event)
				if (!event.defaultPrevented) throw error
			})
		})

	test('10. a lazy chunk that fails to load reloads once, through the app, which saves first', async ({
		page,
		server,
	}) => {
		await page.goto(server.url)
		await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible()
		const loads = loadsOf(server)
		expect(await loads()).toBe(1)
		await page.evaluate(() => {
			const app = (
				window as unknown as {
					__fjader: { beforeReload: (fn: () => Promise<void>) => () => void }
				}
			).__fjader
			app.beforeReload(async () => {
				await new Promise((resolve) => setTimeout(resolve, 200))
				sessionStorage.setItem('saved', 'yes')
			})
		})
		await failChunk(page)
		await expect.poll(loads).toBe(2)
		await page.waitForLoadState('load')
		await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible()
		expect(await page.evaluate(() => sessionStorage.getItem('saved'))).toBe('yes')
		// A second failure within 30 seconds does not reload.
		await failChunk(page)
		await page.waitForTimeout(2000)
		expect(await loads()).toBe(2)
	})
})
