// Cross-scene editing budgets on the fixture (docs/specs/07-cross-scene-editing.md, "Performance
// budgets"): Chromium at four times CPU slowdown, WebKit unthrottled. Keystroke latency is
// editor.perf.ts's: every keystroke there goes through the pane's cross-scene key handling and
// each scene carries the selection's decoration plugin.
import { expect, test } from '../persistent-context'
import { budgets } from './budgets'
import { report } from './measure'

test('cross-scene: deleting across 50 scenes; Select All twice and Copy', async ({ page }) => {
	test.setTimeout(300_000)
	const chromium = page.context().browser()?.browserType().name() === 'chromium'
	const cdp = chromium ? await page.context().newCDPSession(page) : null
	await page.goto('./harness/editor.html')
	await page.waitForFunction(() => window.editor?.ready === true)
	await page.evaluate(async () => {
		await window.editor.importFixture()
		await window.editor.open()
	})
	await page.waitForFunction(() => performance.getEntriesByName('fjader:caret-ready').length > 0)
	await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 4 })

	await page.evaluate(() => window.editor.perf.jump('scene-20-1', 10))
	await page.waitForTimeout(500)
	const ms = await page.evaluate(() => window.editor.perf.deleteAcross('scene-20-1', 50))
	report('cross-delete-50', ms, budgets.crossScene.delete50.phone)

	await page.evaluate(() => window.editor.perf.jump('scene-75-2', 10))
	await page.waitForTimeout(500)
	const copy = await page.evaluate(() => window.editor.perf.copyAll())
	// For the log: the storage worker's part (reading every scene not in memory), measured alone.
	const stored = await page.evaluate(() => window.editor.perf.storageCopy())
	console.log(`copy: ${JSON.stringify({ ...copy, stored })}`)
	expect(copy.chars).toBeGreaterThan(1_000_000)
	report('cross-copy-all', copy.ms, budgets.crossScene.copyAll.phone)
})
