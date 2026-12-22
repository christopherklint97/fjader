// The editor's budgets on the fixture (docs/specs/05-editor-windowing.md, "Performance budgets";
// architecture.md section 13): Chromium at four times CPU slowdown and WebKit unthrottled, both
// held to the phone budget; frame lengths and the heap in Chromium only. Two tests per engine,
// each importing the fixture once: opening (the app), then typing, jumps and scrolling (the
// editor harness page).
import type { CDPSession, Page } from '@playwright/test'
import { expect, test } from '../persistent-context'
import { budgets } from './budgets'
import { FIXTURE } from './fixture-shape'
import { median, percentile, report } from './measure'

const MIDDLE = 'scene-75-2'
const RUNS = 5
const KEYS = 500
const KEY_DELAY_MS = 80
const TEXT = 'the quick brown fox jumps over the lazy dog and runs back home again '
	.repeat(10)
	.slice(0, KEYS)

async function openHarness(page: Page) {
	await page.goto('./harness/editor.html')
	await page.waitForFunction(() => window.editor?.ready === true)
}

/** Imports the fixture and leaves its last position in the middle scene. */
async function prepare(page: Page) {
	await openHarness(page)
	await page.evaluate(async () => {
		await window.editor.importFixture()
		await window.editor.open()
	})
	await page.waitForFunction(() => performance.getEntriesByName('fjader:caret-ready').length > 0)
	// Closing reports the caret's place, which becomes the project's last position.
	await page.evaluate(async (middle) => {
		await window.editor.pane.jumpTo({ sceneId: middle, offset: 0 })
		await window.editor.close()
	}, MIDDLE)
}

/** Sets the main thread's slowdown (Chromium only). */
async function throttle(cdp: CDPSession | null, rate: number) {
	await cdp?.send('Emulation.setCPUThrottlingRate', { rate })
}

const isChromium = (page: Page) => page.context().browser()?.browserType().name() === 'chromium'

test('opening the fixture to an editable caret at the last position, cold', async ({
	page,
	profile,
}) => {
	test.setTimeout(300_000)
	const chromium = isChromium(page)
	await prepare(page)

	/** Median of cold opens: each in a relaunched browser, navigation start to caret painted. */
	const cold = async (rate: number) => {
		const runs: number[] = []
		let last: Page | null = null
		for (let i = 0; i < RUNS; i++) {
			const context = await profile.relaunch()
			const fresh = context.pages()[0] ?? (await context.newPage())
			if (chromium) await throttle(await context.newCDPSession(fresh), rate)
			await fresh.goto(`./#/p/${FIXTURE.projectId}`)
			const mark = await fresh.waitForFunction(
				() => performance.getEntriesByName('fjader:caret-ready')[0]?.startTime ?? null,
				undefined,
				{ timeout: 30_000 },
			)
			runs.push((await mark.jsonValue()) as number)
			// The caret is in the middle scene, with focus.
			expect(
				await fresh.evaluate(
					() => (document.activeElement?.closest('.slot') as HTMLElement | null)?.dataset.sceneId,
				),
			).toBe(MIDDLE)
			last = fresh
		}
		return { ms: median(runs), page: last as Page }
	}

	if (chromium) {
		const phone = await cold(4)
		report('editor-open-cold', phone.ms, budgets.openProject.cold.phone)
		const desktop = await cold(1)
		report('editor-open-cold-desktop', desktop.ms, budgets.openProject.cold.desktop)
		// The heap with the project open, after a forced collection.
		const cdp = await desktop.page.context().newCDPSession(desktop.page)
		await cdp.send('HeapProfiler.enable')
		await cdp.send('HeapProfiler.collectGarbage')
		await cdp.send('Performance.enable')
		const { metrics } = await cdp.send('Performance.getMetrics')
		const used = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0
		report('editor-heap-mb', used / (1024 * 1024), budgets.heapMb.phone)
	} else {
		const phone = await cold(1)
		report('editor-open-cold', phone.ms, budgets.openProject.cold.phone)
	}
})

test('typing, jumps and scrolling on the fixture', async ({ page }) => {
	test.setTimeout(600_000)
	const chromium = isChromium(page)
	const cdp = chromium ? await page.context().newCDPSession(page) : null
	await openHarness(page)
	await page.evaluate(async () => {
		await window.editor.importFixture()
		await window.editor.open()
	})
	await page.waitForFunction(() => performance.getEntriesByName('fjader:caret-ready').length > 0)
	await throttle(cdp, 4)

	// Jumps: first, middle, last, the 10,000-word scene, five never-visited scenes.
	const manuscript = await page.evaluate(() => [...window.editor.project.store.manuscript()])
	const targets = [
		manuscript[0] as string,
		MIDDLE,
		manuscript[manuscript.length - 1] as string,
		FIXTURE.bigSceneId,
		'scene-33-3',
		'scene-66-1',
		'scene-99-4',
		'scene-111-2',
		'scene-144-3',
	]
	const jumps: number[] = []
	for (const sceneId of targets) {
		jumps.push(await page.evaluate((id) => window.editor.perf.jump(id), sceneId))
		// A jump that gave up early would be fast and wrong.
		expect(await page.evaluate(() => window.editor.caret())).toEqual({
			sceneId,
			inView: true,
			focused: true,
		})
		await page.waitForTimeout(300)
	}
	console.log(`jumps: ${jumps.map((ms) => Math.round(ms)).join(', ')}`)
	report('editor-jump-max', Math.max(...jumps), budgets.jumpToScene.phone)

	// Word targets (docs/specs/12-word-targets.md): counting a selection over the whole fixture,
	// still at four times slowdown in Chromium.
	const counts: { ms: number; words: number; total: number }[] = []
	for (let i = 0; i < RUNS; i++) {
		counts.push(await page.evaluate(() => window.editor.perf.selectionWords()))
	}
	expect(counts[0]?.words).toBe(counts[0]?.total)
	console.log(`selection counts: ${counts.map((c) => c.ms.toFixed(2)).join(', ')}`)
	report(
		'targets-selection-words',
		Math.max(...counts.map((c) => c.ms)),
		budgets.selectionWords.phone,
	)

	// From here on the word-targets indicator is mounted, as on the project screen, with both
	// targets set: the keystroke budgets hold with it (docs/specs/12-word-targets.md).
	await page.evaluate(() => window.editor.mountTargets())

	/** Types KEYS characters KEY_DELAY_MS apart in the middle of a scene; returns the latencies. */
	const typeIn = async (sceneId: string, chars: number) => {
		await page.evaluate(({ sceneId, offset }) => window.editor.perf.jump(sceneId, offset), {
			sceneId,
			offset: Math.floor(chars / 2),
		})
		await page.waitForTimeout(500)
		const before = await page.evaluate(() => window.editor.targetsText())
		// Both targets are mounted: the manuscript and daily bars. The phone viewport hides the
		// "today" text by design, so the bars are what proves the daily target is live here.
		expect(before).not.toBeNull()
		await expect(page.locator('#targets [role="progressbar"]')).toHaveCount(2)
		await page.evaluate(() => window.editor.perf.latencyStart())
		await page.keyboard.type(TEXT, { delay: KEY_DELAY_MS })
		await page.waitForTimeout(800)
		const samples = await page.evaluate(() => window.editor.perf.latencyStop())
		expect(await page.evaluate((id) => window.editor.text(id), sceneId)).toContain(TEXT)
		// The indicator followed the typing.
		expect(await page.evaluate(() => window.editor.targetsText())).not.toBe(before)
		expect(samples.length).toBeGreaterThan(KEYS * 0.9)
		return samples
	}

	const small = await page.evaluate(() => window.editor.perf.sceneNear(500))
	const typed = await typeIn(small.sceneId, small.chars)
	report('editor-keystroke-500w-p95', percentile(typed, 95), budgets.keystroke.p95.phone)
	report('editor-keystroke-500w-p99', percentile(typed, 99), budgets.keystroke.p99.phone)

	// The 10,000-word scene: Chromium unthrottled (the known exception), WebKit as always.
	await throttle(cdp, 1)
	const big = await page.evaluate(
		(id) => window.editor.project.store.stats(id).chars,
		FIXTURE.bigSceneId,
	)
	const typedBig = await typeIn(FIXTURE.bigSceneId, big)
	report('editor-keystroke-10kw-p95', percentile(typedBig, 95), budgets.keystroke.p95.phone)
	report('editor-keystroke-10kw-p99', percentile(typedBig, 99), budgets.keystroke.p99.phone)

	await page.evaluate(() => window.editor.unmountTargets())

	// Scrolling while scenes mount and unmount, at the phone setting: a slow scroll, a scripted
	// fling and, in Chromium, real touch flicks. The tracked paragraph must not shift, no slot in the
	// viewport may stay unmounted, and (Chromium) no frame may be long.
	await throttle(cdp, 4)
	await page.evaluate(() => window.editor.perf.jump('scene-48-1'))
	const slow = await page.evaluate(() => window.editor.perf.scroll('slow', 6))
	console.log(`slow: ${JSON.stringify(slow)}`)
	await page.evaluate(() => window.editor.perf.jump('scene-112-1'))
	const fling = await page.evaluate(() => window.editor.perf.scroll('fling'))
	console.log(`fling: ${JSON.stringify(fling)}`)
	const runs = [slow, fling]
	if (cdp) {
		await page.evaluate(() => window.editor.perf.jump('scene-90-1'))
		const box = (await page.locator('.fj-editor').boundingBox()) as {
			x: number
			y: number
			width: number
			height: number
		}
		const x = box.x + box.width / 2
		await page.evaluate(() => window.editor.perf.watchStart())
		for (const [from, to] of [
			[0.8, 0.2],
			[0.8, 0.2],
			[0.2, 0.8],
			[0.2, 0.8],
		] as const) {
			const fromY = box.y + box.height * from
			const toY = box.y + box.height * to
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchStart',
				touchPoints: [{ x, y: fromY, id: 1 }],
			})
			const steps = 6
			for (let i = 1; i <= steps; i++) {
				await cdp.send('Input.dispatchTouchEvent', {
					type: 'touchMove',
					touchPoints: [{ x, y: fromY + ((toY - fromY) * i) / steps, id: 1 }],
				})
			}
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
			await page.waitForTimeout(1200)
		}
		const touch = await page.evaluate(() => window.editor.perf.watchStop())
		console.log(`touch flicks: ${JSON.stringify(touch)}`)
		expect(touch?.distancePx ?? 0).toBeGreaterThan(500)
		if (touch) runs.push(touch)
	}
	report(
		'editor-scroll-shift-px',
		Math.max(...runs.map((run) => run.maxShiftPx)),
		budgets.scrollShiftPx.phone,
	)
	report(
		'editor-fling-blank-ms',
		Math.max(...runs.map((run) => run.maxBlankMs)),
		budgets.blankDuringScroll.phone,
	)
	if (chromium) {
		report('editor-fling-longest-frame', fling.frameMax, budgets.blankDuringScroll.phone)
		// Unthrottled, for the log only: the budgets above are the phone's.
		await throttle(cdp, 1)
		await page.evaluate(() => window.editor.perf.jump('scene-130-1'))
		const fast = await page.evaluate(() => window.editor.perf.scroll('fling'))
		console.log(`fling, unthrottled: ${JSON.stringify(fast)}`)
	}
})
