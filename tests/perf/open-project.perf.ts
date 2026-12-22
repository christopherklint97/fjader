// "Open project to an editable cursor", the part package 04 owns (docs/specs/04-project-state.md,
// "Performance budgets"): from navigation to openProject resolved with the fixture's tree in
// memory, at four times CPU slowdown in Chromium. Package 05 measures the whole budget.
import { test } from '../persistent-context'
import { budgets } from './budgets'
import { FIXTURE } from './fixture-shape'
import { median, report, withCpuThrottle } from './measure'
import { printTimeline, startProfile, stopProfile } from './profile'

const SLOWDOWN_MS = Number(process.env.FJADER_PERF_SLOWDOWN_MS ?? 0)

const RUNS = 5

test('navigation to the project open, fixture, 4x CPU slowdown', async ({ page, context }) => {
	test.skip(test.info().project.name !== 'perf-chromium', 'the budget is set for Chromium')
	test.setTimeout(180_000)
	await page.goto('./harness/storage.html')
	await page.waitForFunction(() => window.harness?.ready === true)
	await page.evaluate(async (id) => {
		const h = window.harness
		const client = h.createStorageClient()
		await client.open({ projectId: id, importFrom: await h.fixture() })
		await client.close()
	}, FIXTURE.projectId)

	const runs: number[] = []
	for (let i = 0; i < RUNS; i++) {
		const fresh = await context.newPage()
		await withCpuThrottle(fresh, 4)
		if (SLOWDOWN_MS > 0)
			await fresh.addInitScript((ms) => {
				const end = performance.now() + ms
				while (performance.now() < end) {}
			}, SLOWDOWN_MS)
		const cdp = i === RUNS - 1 ? await startProfile(fresh) : null
		// A query string of its own makes each run a full navigation.
		await fresh.goto(`./?run=${i}#/p/${FIXTURE.projectId}`)
		const mark = await fresh.waitForFunction(
			() => performance.getEntriesByName('fjader:project-open')[0]?.startTime ?? null,
			undefined,
			{ timeout: 30_000 },
		)
		runs.push((await mark.jsonValue()) as number)
		await stopProfile(cdp, 'open-project')
		if (cdp) await printTimeline(fresh, 'open-project')
		// Leave the project the way the writer does, so that the next run finds it unlocked.
		await fresh.evaluate(() => {
			location.hash = '#/'
		})
		await fresh.getByRole('heading', { level: 2, name: 'Library' }).waitFor()
		await fresh.waitForFunction(async () => {
			const held = (await navigator.locks.query()).held ?? []
			return held.length === 0
		})
		await fresh.close()
	}
	report('open-project-to-stores', median(runs), budgets.openProject.toStores.phone)
})
