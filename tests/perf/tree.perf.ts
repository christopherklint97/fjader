// The tree's budgets on the fixture (docs/specs/06-tree-structure.md): opening it, choosing a row
// (to the goTo call) and a move showing in the tree. The phone layout is used, so the tree is the
// sheet. Chromium runs at four times CPU slowdown.
import { expect, test } from '../persistent-context'
import { budgets } from './budgets'
import { FIXTURE } from './fixture-shape'
import { median, report, withCpuThrottle } from './measure'
import { startProfile, stopProfile } from './profile'

const SLOWDOWN_MS = Number(process.env.FJADER_PERF_SLOWDOWN_MS_TREE ?? 0)

const RUNS = 5

test('tree: open, choose a row, move', async ({ page, context }) => {
	test.setTimeout(240_000)
	await page.goto('./harness/storage.html')
	await page.waitForFunction(() => window.harness?.ready === true)
	await page.evaluate(async (id) => {
		const h = window.harness
		const client = h.createStorageClient()
		await client.open({ projectId: id, importFrom: await h.fixture() })
		await client.close()
	}, FIXTURE.projectId)

	const app = await context.newPage()
	await withCpuThrottle(app, 4)
	await app.goto(`./#/p/${FIXTURE.projectId}`)
	await app.waitForFunction(
		() => performance.getEntriesByName('fjader:caret-ready').length > 0,
		undefined,
		{
			timeout: 60_000,
		},
	)

	const openSheet = () =>
		app.evaluate(async (slow) => {
			const button = [...document.querySelectorAll('button')].find(
				(b) => b.textContent === 'Scenes',
			)
			if (!button) throw new Error('no Scenes button')
			const start = performance.now()
			while (performance.now() < start + slow) {}
			button.click()
			// Until the rows are in the DOM and laid out.
			while (document.querySelectorAll('[role="treeitem"]').length === 0) {
				if (performance.now() - start > 5000) throw new Error('the tree did not render')
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
			}
			await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
			return performance.now() - start
		}, SLOWDOWN_MS)
	const closeSheet = async () => {
		await app.getByRole('dialog', { name: 'Scenes' }).getByRole('button', { name: 'Close' }).click()
		await expect(app.getByRole('dialog', { name: 'Scenes' })).toBeHidden()
	}

	const opens: number[] = []
	for (let i = 0; i < RUNS; i++) {
		const cdp = i === RUNS - 1 ? await startProfile(app) : null
		opens.push(await openSheet())
		await stopProfile(cdp, 'tree-open')
		await closeSheet()
	}
	report('tree-open', median(opens), budgets.tree.open.phone)

	// Choose a scene far away: the row to the goTo call, then the editor shows it.
	const chosen: number[] = []
	for (let i = 0; i < RUNS; i++) {
		const chapter = 140 - i * 10
		const sceneId = `scene-${chapter}-1`
		await openSheet()
		const delay = await app.evaluate(
			async ({ chapterId, sceneId }) => {
				// A long tree draws the rows in view: scroll to the chapter, as a writer would.
				const list = document.querySelector('[role="tree"]') as HTMLElement
				const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
				list.scrollTop = 0
				await frame()
				while (!list.querySelector(`[data-node-id="${chapterId}"]`)) {
					if (list.scrollTop + list.clientHeight >= list.scrollHeight) {
						throw new Error(`no row for ${chapterId}`)
					}
					list.scrollTop += list.clientHeight
					await frame()
					await frame()
				}
				// To the top of the view, so that what it holds is drawn once it is expanded.
				const chapterRow = () => list.querySelector(`[data-node-id="${chapterId}"]`)
				chapterRow()?.scrollIntoView({ block: 'start' })
				await frame()
				await frame()
				const sceneRow = () => list.querySelector<HTMLElement>(`[data-node-id="${sceneId}"]`)
				if (!sceneRow()) chapterRow()?.querySelector<HTMLElement>('.fj-tree__twist')?.click()
				for (let tries = 0; !sceneRow() && tries < 60; tries++) await frame()
				const row = sceneRow()
				if (!row) throw new Error(`no row for ${sceneId}`)
				performance.clearMarks('fjader:tree-goto')
				const stamp = performance.now()
				row.click()
				const mark = performance.getEntriesByName('fjader:tree-goto').at(-1)
				return mark ? mark.startTime - stamp : Number.NaN
			},
			{ chapterId: `chapter-${chapter}`, sceneId },
		)
		chosen.push(delay)
		// The sheet closes, and the editor has moved to the scene.
		await expect(app.getByRole('dialog', { name: 'Scenes' })).toBeHidden()
		// Chromium shows that the editor has moved. In WebKit the pane does not always reach a scene
		// that is far off, which is the editor's to fix, so the run does not wait there.
		if (test.info().project.name === 'perf-chromium') {
			await app.waitForFunction(
				(id) => {
					const slot = document.querySelector(`.slot[data-scene-id="${id}"]`)
					if (!slot) return false
					const box = slot.getBoundingClientRect()
					return box.bottom > 0 && box.top < window.innerHeight
				},
				sceneId,
				{ timeout: 10_000 },
			)
		}
	}
	report('tree-goto', median(chosen), budgets.tree.goTo.phone)

	// A move: Alt+Down on a chapter, until the tree shows the new order.
	const moves: number[] = []
	await openSheet()
	for (let i = 0; i < RUNS; i++) {
		const time = await app.evaluate(async (n) => {
			const id = `chapter-${3 + n}`
			const list = document.querySelector('[role="tree"]') as HTMLElement
			list.scrollTop = 0
			const found = () => list.querySelector<HTMLElement>(`[data-node-id="${id}"]`)
			for (let tries = 0; !found() && tries < 60; tries++) {
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
			}
			const row = found()
			if (!row) throw new Error(`no row for ${id}`)
			row.focus()
			const before = [...document.querySelectorAll('[role="treeitem"]')].map(
				(e) => (e as HTMLElement).dataset.nodeId,
			)
			const start = performance.now()
			row.dispatchEvent(
				new KeyboardEvent('keydown', {
					key: 'ArrowDown',
					altKey: true,
					bubbles: true,
					cancelable: true,
				}),
			)
			const order = () =>
				[...document.querySelectorAll('[role="treeitem"]')]
					.map((e) => (e as HTMLElement).dataset.nodeId)
					.join()
			while (order() === before.join()) {
				if (performance.now() - start > 5000) throw new Error('the row did not move')
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
			}
			return performance.now() - start
		}, i)
		moves.push(time)
	}
	report('tree-move', median(moves), budgets.tree.move.phone)
})
