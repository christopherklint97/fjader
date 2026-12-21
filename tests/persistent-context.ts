// A test whose `context` and `page` come from a persistent browser profile in a temporary
// directory. WebKit offers no OPFS to Playwright's default (ephemeral) contexts, so every storage
// test runs in one of these (docs/spikes/results/B.md ran the same way).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test as base } from '@playwright/test'

export { expect } from '@playwright/test'

export const test = base.extend({
	context: async (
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
		const context = await playwright[browserName].launchPersistentContext(dir, {
			baseURL,
			viewport,
			deviceScaleFactor,
			isMobile,
			hasTouch,
			userAgent,
		})
		try {
			await use(context)
		} finally {
			await context.close().catch(() => {})
			rmSync(dir, { recursive: true, force: true })
		}
	},
	page: async ({ context }, use) => {
		await use(context.pages()[0] ?? (await context.newPage()))
	},
})
