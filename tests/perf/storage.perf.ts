// The storage budgets of docs/specs/03-storage-worker.md, measured on the fixture through the
// harness page. CPU throttling does not reach workers, so these run unthrottled and are held to
// the phone budgets.
import type { Page } from '@playwright/test'
import { test } from '../persistent-context'
import { budgets } from './budgets'
import { FIXTURE } from './fixture-shape'
import { median, percentile, report } from './measure'

const RUNS = 5
const TYPING_MS = 5 * 60 * 1000
const CHANGE_MS = 100

async function openHarness(page: Page): Promise<void> {
	await page.goto('./harness/storage.html')
	await page.waitForFunction(() => window.harness?.ready === true)
}

/** Imports the fixture into this context's storage and closes it again. */
async function importFixture(page: Page): Promise<void> {
	await openHarness(page)
	await page.evaluate(async (id) => {
		const h = window.harness
		const client = h.createStorageClient()
		await client.open({ projectId: id, importFrom: await h.fixture() })
		await client.close()
	}, FIXTURE.projectId)
}

test('storage: worker start to tree loaded, cold', async ({ page, profile }) => {
	await importFixture(page)
	const runs: number[] = []
	for (let i = 0; i < RUNS; i++) {
		// A new browser on the same profile: the project is stored, nothing is loaded.
		const context = await profile.relaunch()
		const fresh = context.pages()[0] ?? (await context.newPage())
		await openHarness(fresh)
		runs.push(
			await fresh.evaluate(async (id) => {
				const client = window.harness.createStorageClient()
				const start = performance.now()
				await client.open({ projectId: id })
				const tree = await client.loadTree()
				const ms = performance.now() - start
				if (tree.length < 700) throw new Error('the tree is not the fixture')
				await client.close()
				return ms
			}, FIXTURE.projectId),
		)
	}
	report('storage-worker-to-tree', Math.max(...runs), budgets.openProject.workerToTree.phone)
})

test('storage: scene loads and stored size', async ({ page }) => {
	await openHarness(page)
	const result = await page.evaluate(
		async ({ id, logged }) => {
			const h = window.harness
			const c = h.harnessClient()
			// Imported and kept open: closing would compact the logged scene's updates.
			await c.client.open({ projectId: id, importFrom: await h.fixture() })
			const scenes = (await c.client.loadTree()).filter(
				(n) => n.kind === 'scene' && n.trashedAt === null,
			)
			const load = async (sceneId: string) => {
				const start = performance.now()
				const [doc] = await c.client.openDocs([sceneId])
				if (!doc) throw new Error('no document')
				h.loadDoc(doc)
				return performance.now() - start
			}
			// Warm: the worker and the database are open; one load first.
			await load(scenes[0]?.id ?? '')
			const warm: number[] = []
			for (let i = 0; i < 100; i++) {
				const scene = scenes[(i * 37) % scenes.length]
				if (scene) warm.push(await load(scene.id))
			}
			const withLog: number[] = []
			for (let i = 0; i < 5; i++) withLog.push(await load(logged))
			const [doc] = await c.client.openDocs([logged])
			// The files are measured while the project is open: the worker is ended without closing.
			c.terminate()
			let files: Awaited<ReturnType<typeof h.dbFiles>> = []
			for (let i = 0; i < 50 && files.length === 0; i++) {
				files = await h.dbFiles(id).catch(() => [])
				if (files.length === 0) await new Promise((r) => setTimeout(r, 100))
			}
			return { warm, withLog, updates: doc?.updates.length, files }
		},
		{ id: FIXTURE.projectId, logged: FIXTURE.loggedScene },
	)
	if (result.updates !== FIXTURE.loggedUpdates) {
		throw new Error(`the logged scene has ${result.updates} updates`)
	}
	report('storage-load-scene-p95', percentile(result.warm, 95), budgets.loadScene.phone)
	report('storage-load-scene-200-updates', median(result.withLog), budgets.loadScene.phone)
	const bytes = result.files.reduce((sum, f) => sum + f.size, 0)
	report('storage-stored-size-mb', bytes / 1024 / 1024, budgets.storedSizeMb.phone)
})

test('storage: five minutes of typing', async ({ page }) => {
	test.setTimeout(TYPING_MS + 120_000)
	await importFixture(page)
	const result = await page.evaluate(
		async ({ id, duration, every }) => {
			const h = window.harness
			const c = h.harnessClient()
			await c.client.open({ projectId: id })
			const scene = (await c.client.loadTree()).find((n) => n.kind === 'scene')
			if (!scene) throw new Error('no scene')
			const [doc] = await c.client.openDocs([scene.id])
			const typist = new h.Typist(scene.id, doc ?? null, 3)
			const sentAt = new Map<number, number>()
			const durable: number[] = []
			const mainThread: number[] = []
			c.client.on((e) => {
				if (e.type !== 'durable' || e.sceneId !== scene.id) return
				const now = performance.now()
				for (const [seq, at] of sentAt) {
					if (seq > e.seq) continue
					durable.push(now - at)
					sentAt.delete(seq)
				}
			})
			await c.debug('timings')
			const end = performance.now() + duration
			while (performance.now() < end) {
				const start = performance.now()
				const u = typist.next()
				c.client.appendUpdate(scene.id, u.seq, u.bytes)
				const after = performance.now()
				mainThread.push(after - start)
				sentAt.set(u.seq, start)
				await new Promise((r) => setTimeout(r, every))
			}
			await c.client.flush()
			const batches = await c.debug<number[]>('timings')
			await c.client.close()
			return { durable, mainThread, batches, left: sentAt.size, changes: typist.seq }
		},
		{ id: FIXTURE.projectId, duration: TYPING_MS, every: CHANGE_MS },
	)
	if (result.left > 0) throw new Error(`${result.left} changes never became durable`)
	console.log(`${result.changes} changes, ${result.batches.length} write batches`)
	report('storage-write-batch-p95', percentile(result.batches, 95), budgets.writeBatchP95.phone)
	report(
		'storage-change-durable-p95',
		percentile(result.durable, 95),
		budgets.changeDurableP95.phone,
	)
	report(
		'storage-change-main-thread-p95',
		percentile(result.mainThread, 95),
		budgets.changeMainThreadP95.phone,
	)
})
