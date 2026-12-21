// A test whose `context` and `page` come from a persistent browser profile in a temporary
// directory. WebKit offers no OPFS to Playwright's default (ephemeral) contexts, so every storage
// test runs in one of these (docs/spikes/results/B.md ran the same way).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { type BrowserContext, test as base } from '@playwright/test'

export { expect } from '@playwright/test'

export interface Profile {
	/** Closes the browser and starts it again on the same profile, as after a cold start: the
	 * stored data stays, nothing is loaded. Earlier pages are gone; use the new context's. */
	relaunch(): Promise<BrowserContext>
}

export const test = base.extend<{ profile: Profile & { context: () => BrowserContext } }>({
	profile: async (
		{
			playwright,
			browserName,
			baseURL,
			viewport,
			deviceScaleFactor,
			isMobile,
			hasTouch,
			userAgent,
		},
		use,
	) => {
		const dir = mkdtempSync(path.join(tmpdir(), 'fjader-profile-'))
		let current = null as BrowserContext | null
		const launch = async () => {
			await current?.close().catch(() => {})
			current = await playwright[browserName].launchPersistentContext(dir, {
				baseURL,
				viewport,
				deviceScaleFactor,
				isMobile,
				hasTouch,
				userAgent,
			})
			return current
		}
		const first = await launch()
		try {
			await use({ relaunch: launch, context: () => current ?? first })
		} finally {
			await current?.close().catch(() => {})
			rmSync(dir, { recursive: true, force: true })
		}
	},
	context: async ({ profile }, use) => {
		await use(profile.context())
	},
	page: async ({ context }, use) => {
		await use(context.pages()[0] ?? (await context.newPage()))
	},
})
