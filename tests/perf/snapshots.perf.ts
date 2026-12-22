// The snapshot budgets of docs/specs/11-snapshots.md, on the fixture: taking a snapshot in the
// worker, the first write of a sitting (which takes the automatic snapshot), restoring a scene
// shown in the editor, and comparing two versions of the 10,000-word scene. Chromium runs the
// main-thread parts at four times CPU slowdown, WebKit unthrottled; the worker is never slowed.
import type { Page } from '@playwright/test'
import { test } from '../persistent-context'
import { budgets } from './budgets'
import { FIXTURE } from './fixture-shape'
import { median, report, withCpuThrottle } from './measure'

const RUNS = 5

async function openStorageHarness(page: Page): Promise<void> {
	await page.goto('./harness/storage.html')
	await page.waitForFunction(() => window.harness?.ready === true)
}

test('snapshots: take one in the worker, and the first write of a sitting', async ({ page }) => {
	await openStorageHarness(page)
	await page.evaluate(async (id) => {
		const h = window.harness
		const client = h.createStorageClient()
		await client.open({ projectId: id, importFrom: await h.fixture() })
		await client.close()
	}, FIXTURE.projectId)
	const result = await page.evaluate(
		async ({ id, big }) => {
			const h = window.harness
			const c = h.harnessClient()
			await c.client.open({ projectId: id })
			const tree = await c.client.loadTree()
			// The scene nearest to 3,000 words, other than the big one.
			const mid = tree
				.filter((n) => n.kind === 'scene' && n.id !== big && n.words <= 3000)
				.sort((a, b) => b.words - a.words)[0]
			if (!mid) throw new Error('no scene of about 3,000 words')

			// The first write of a sitting in the 10,000-word scene stores its automatic snapshot.
			const [doc] = await c.client.openDocs([big])
			const typist = new h.Typist(big, doc ?? null, 9)
			await c.debug('timings')
			const u = typist.next()
			c.client.appendUpdate(big, u.seq, u.bytes)
			await c.client.flush()
			const first = await c.debug<number[]>('timings')
			const auto = (await c.client.listSnapshots(big)).filter((s) => s.kind === 'auto').length

			const take = async (sceneId: string) => {
				const runs: number[] = []
				for (let i = 0; i < 5; i++) {
					const start = performance.now()
					await c.client.createSnapshot(sceneId, 'manual')
					runs.push(performance.now() - start)
				}
				return runs
			}
			const bigRuns = await take(big)
			const midRuns = await take(mid.id)
			await c.client.close()
			return { first, auto, bigRuns, midRuns, midWords: mid.words }
		},
		{ id: FIXTURE.projectId, big: FIXTURE.bigSceneId },
	)
	if (result.auto !== 1) throw new Error(`${result.auto} automatic snapshots, expected 1`)
	console.log(`3,000-word scene: ${result.midWords} words`)
	report('snapshot-take-3000', median(result.midRuns), budgets.snapshotScene.phone)
	report('snapshot-take-10000', Math.max(...result.bigRuns), budgets.snapshotScene.phone)
	report('snapshot-first-write-batch', Math.max(...result.first), budgets.writeBatchP95.phone)
})

test('snapshots: restore and compare in the editor', async ({ page }) => {
	test.setTimeout(300_000)
	await page.goto('./harness/editor.html')
	await page.waitForFunction(() => window.editor?.ready === true)
	await page.evaluate(async () => {
		await window.editor.importFixture()
		await window.editor.open()
	})
	await page.waitForFunction(() => performance.getEntriesByName('fjader:caret-ready').length > 0)
	await withCpuThrottle(page, 4)

	const mid = await page.evaluate(() => window.editor.perf.sceneNear(3000))
	// One restore first: code and caches are warm, as they are for the writer's second restore.
	await page.evaluate((id) => window.editor.perf.restore(id), mid.sceneId)
	const midRuns: number[] = []
	const bigRuns: number[] = []
	for (let i = 0; i < RUNS; i++) {
		midRuns.push(await page.evaluate((id) => window.editor.perf.restore(id), mid.sceneId))
		bigRuns.push(await page.evaluate((id) => window.editor.perf.restore(id), FIXTURE.bigSceneId))
	}
	console.log(`restore runs, 3,000 words: ${midRuns.map(Math.round).join(', ')}`)
	console.log(`restore runs, 10,000 words: ${bigRuns.map(Math.round).join(', ')}`)
	report('snapshot-restore-3000', median(midRuns), budgets.restoreScene.upTo3000Words.phone)
	report('snapshot-restore-10000', median(bigRuns), budgets.restoreScene.words10000.phone)

	const compare = await page.evaluate((id) => window.editor.perf.compare(id), FIXTURE.bigSceneId)
	console.log(`compare: ${compare.edits} paragraphs changed`)
	report('snapshot-compare-10000', compare.ms, budgets.compareScene.phone)
})
