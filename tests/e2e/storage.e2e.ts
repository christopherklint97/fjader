// The storage worker in a real browser, through the harness page (docs/specs/03-storage-worker.md,
// criteria 1, 9, 10, 12 to 16, 18 and 19). The kill test (criterion 8) is in storage-kill.e2e.ts.
import type { Page } from '@playwright/test'
import { expect, test } from '../persistent-context'

const HARNESS = './harness/storage.html'

async function openHarness(page: Page): Promise<void> {
	await page.goto(HARNESS)
	await page.waitForFunction(() => window.harness?.ready === true)
}

test.beforeEach(async ({ page }) => {
	await openHarness(page)
})

test('1: typed changes survive close and reopen', async ({ page }) => {
	const result = await page.evaluate(async () => {
		const h = window.harness
		const s = await h.session('p1', { create: 'Roman' })
		const seq = s.type(300)
		await s.durable(seq)
		const expected = s.typist.text()
		await s.client.close()
		const again = await h.session('p1')
		const [doc] = await again.client.openDocs([again.sceneId])
		const meta = await again.client.getMeta()
		await again.client.close()
		return { text: doc ? h.storedText(doc) : null, expected, lastSeq: doc?.lastSeq, meta }
	})
	expect(result.text).toBe(result.expected)
	expect(result.lastSeq).toBe(300)
	expect(result.meta.title).toBe('Roman')
})

test('16: pragmas of an open project', async ({ page }) => {
	const values = await page.evaluate(async () => {
		const s = await window.harness.session('p1', { create: 'P' })
		const one = async (name: string) => (await s.sql(`PRAGMA ${name}`))[0]?.[0]
		const result = {
			journal: await one('journal_mode'),
			synchronous: await one('synchronous'),
			locking: await one('locking_mode'),
			foreignKeys: await one('foreign_keys'),
			version: await one('user_version'),
		}
		await s.client.close()
		return result
	})
	expect(values).toEqual({
		journal: 'wal',
		synchronous: 1,
		locking: 'exclusive',
		foreignKeys: 1,
		version: 1,
	})
})

test('13: random bytes are rejected as corrupt and leave no project', async ({ page }) => {
	const result = await page.evaluate(async () => {
		const h = window.harness
		const client = h.createStorageClient()
		const bytes = new Uint8Array(1 << 20)
		for (let i = 0; i < bytes.length; i += 65536)
			crypto.getRandomValues(bytes.subarray(i, i + 65536))
		let code: string | null = null
		try {
			await client.open({ projectId: h.newProjectId(), importFrom: bytes })
		} catch (error) {
			code = (error as { code: string }).code
		}
		return { code, projects: await h.listProjects() }
	})
	expect(result).toEqual({ code: 'corrupt', projects: [] })
})

test('14: listProjects reads info.json without starting a worker', async ({ page, context }) => {
	await page.evaluate(async () => {
		const h = window.harness
		const a = await h.session('first', { create: 'First' })
		await a.durable(a.type(40))
		await a.client.close()
		const b = await h.session('second', { create: 'Second' })
		await b.client.close()
	})
	const fresh = await context.newPage()
	await fresh.addInitScript(() => {
		const Original = Worker
		;(window as unknown as { workers: number }).workers = 0
		;(window as { Worker: typeof Worker }).Worker = class extends Original {
			constructor(url: string | URL, options?: WorkerOptions) {
				super(url, options)
				;(window as unknown as { workers: number }).workers++
			}
		}
	})
	await openHarness(fresh)
	const result = await fresh.evaluate(async () => ({
		projects: await window.harness.listProjects(),
		workers: (window as unknown as { workers: number }).workers,
	}))
	expect(result.workers).toBe(0)
	expect(result.projects.map((p) => p.title)).toEqual(['Second', 'First'])
	const first = result.projects[1]
	expect(first?.words).toBeGreaterThan(30)
	expect(first?.updatedAt).toBeGreaterThan(Date.now() - 60_000)
	expect(first?.schemaVersion).toBe(1)
})

test('15: without OPFS open rejects with unavailable', async ({ page }) => {
	await page.addInitScript(() => {
		// biome-ignore lint/suspicious/noExplicitAny: removing a platform method for the test
		delete (StorageManager.prototype as any).getDirectory
	})
	await openHarness(page)
	const codes = await page.evaluate(async () => {
		const h = window.harness
		const code = (p: Promise<unknown>) =>
			p.then(
				() => 'resolved',
				(e) => (e as { code: string }).code,
			)
		return {
			open: await code(
				h.createStorageClient().open({ projectId: 'p1', create: { title: 'x', lang: 'en' } }),
			),
			list: await code(h.listProjects()),
		}
	})
	expect(codes).toEqual({ open: 'unavailable', list: 'unavailable' })
})

test('9: a second tab waits for the lock; two projects open at once', async ({ page, context }) => {
	await page.evaluate(async () => {
		await window.harness.session('shared', { create: 'Shared' })
	})
	const second = await context.newPage()
	await openHarness(second)
	await second.evaluate(() => {
		const h = window.harness
		const c = h.harnessClient()
		const w = window as unknown as { opened: Promise<number>; waiting: () => boolean }
		w.waiting = () => c.events.some((e) => e.type === 'lock-waiting')
		w.opened = c.client.open({ projectId: 'shared' }).then(() => Date.now())
	})
	await second.waitForFunction(() => (window as unknown as { waiting: () => boolean }).waiting())
	const closedAt = await page.evaluate(async () => {
		await window.harness.s?.client.close()
		return Date.now()
	})
	const openedAt = await second.evaluate(
		() => (window as unknown as { opened: Promise<number> }).opened,
	)
	expect(openedAt - closedAt).toBeLessThan(1000)

	// Two different projects at once.
	const both = await Promise.all(
		[page, second].map((p, i) =>
			p.evaluate(async (i) => {
				const s = await window.harness.session(`own-${i}`, { create: `Own ${i}` })
				await s.durable(s.type(5))
				return s.events.some((e) => e.type === 'lock-waiting')
			}, i),
		),
	)
	expect(both).toEqual([false, false])
})

test('10: a newer schema is rejected and its files are left as they were', async ({ page }) => {
	const result = await page.evaluate(async () => {
		const h = window.harness
		const s = await h.session('nv', { create: 'Newer' })
		await s.durable(s.type(5))
		await s.sql('PRAGMA user_version = 99')
		await s.client.close()
		// The files are readable once the closed worker has let go of them.
		const read = async () => {
			for (let i = 0; i < 50; i++) {
				const files = await h.dbFiles('nv', true).catch(() => [])
				if (files.length > 0) return files
				await new Promise((r) => setTimeout(r, 100))
			}
			return []
		}
		const before = await read()
		const c = h.harnessClient()
		const code = await c.client.open({ projectId: 'nv' }).then(
			() => 'opened',
			(e) => (e as { code: string }).code,
		)
		const after = await read()
		return { code, files: before.length, before, after }
	})
	expect(result.code).toBe('newer-schema')
	expect(result.files).toBeGreaterThan(0)
	expect(result.after).toEqual(result.before)
})

test('12: the imported fixture fits in 30 MB with a WAL under 2 MB', async ({ page }) => {
	test.setTimeout(120_000)
	const result = await page.evaluate(async () => {
		const h = window.harness
		const c = h.harnessClient()
		await c.client.open({ projectId: 'fixture', importFrom: await h.fixture(), importTitle: 'F' })
		const tree = await c.client.loadTree()
		// End the worker without closing, so that the files are as they are while open.
		c.terminate()
		let files: Awaited<ReturnType<typeof h.dbFiles>> = []
		for (let i = 0; i < 50; i++) {
			try {
				files = await h.dbFiles('fixture')
				break
			} catch {
				await new Promise((r) => setTimeout(r, 100))
			}
		}
		return { scenes: tree.filter((n) => n.kind === 'scene').length, files }
	})
	expect(result.scenes).toBe(602)
	const total = result.files.reduce((sum, f) => sum + f.size, 0)
	const wal = result.files.find((f) => f.name.endsWith('-wal'))
	expect(result.files.some((f) => f.name === '/project.db')).toBe(true)
	expect(total).toBeLessThanOrEqual(30 * 1024 * 1024)
	expect(wal?.size ?? 0).toBeLessThanOrEqual(2 * 1024 * 1024)
})

test('19: info.json bytes after open, flush and close', async ({ page }) => {
	const result = await page.evaluate(async () => {
		const h = window.harness
		const s = await h.session('p1', { create: 'Info' })
		const sizes: [number, number][] = []
		const measure = async () => {
			const [[count, size]] = (await s.sql(
				'SELECT * FROM pragma_page_count, pragma_page_size',
			)) as [[number, number]]
			const info = JSON.parse((await h.readProjectFile('p1', 'info.json')) ?? '{}')
			sizes.push([info.bytes, count * size])
		}
		await measure()
		for (let i = 0; i < 20; i++) {
			const u = s.typist.type('word '.repeat(200))
			s.client.appendUpdate(s.sceneId, u.seq, u.bytes)
		}
		const seq = s.type(400)
		await s.durable(seq)
		await s.client.flush()
		await measure()
		const [[count, size]] = (await s.sql('SELECT * FROM pragma_page_count, pragma_page_size')) as [
			[number, number],
		]
		await s.client.close()
		const info = JSON.parse((await h.readProjectFile('p1', 'info.json')) ?? '{}')
		sizes.push([info.bytes, count * size])
		return sizes
	})
	for (const [info, actual] of result) {
		expect(Math.abs(info - actual)).toBeLessThanOrEqual(actual * 0.05)
	}
	expect(result[1]?.[1]).toBeGreaterThan(result[0]?.[1] ?? 0)
})

test.describe('18: restart', () => {
	test('restart() and a crash: lock taken at once, pending rejected, updates stored once', async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const h = window.harness
			const s = await h.session('p1', { create: 'R' })
			// The SceneStore's part: hold every change until durable, re-send after restarted.
			const held = new Map<number, Uint8Array>()
			const send = () => {
				const u = s.typist.next()
				held.set(u.seq, u.bytes)
				s.client.appendUpdate(s.sceneId, u.seq, u.bytes)
			}
			s.client.on((e) => {
				if (e.type === 'durable') for (const seq of held.keys()) if (seq <= e.seq) held.delete(seq)
				if (e.type === 'restarted') {
					for (const [seq, bytes] of [...held].sort((a, b) => a[0] - b[0])) {
						s.client.appendUpdate(s.sceneId, seq, bytes)
					}
				}
			})
			for (let i = 0; i < 20; i++) send()
			const pending = s.client.loadTree().then(
				() => 'resolved',
				(e) => (e as { code: string }).code,
			)
			const started = performance.now()
			await s.client.restart()
			const restartMs = performance.now() - started
			const pendingCode = await pending
			for (let i = 0; i < 20; i++) send()

			// A crash from outside.
			s.crash()
			await new Promise<void>((resolve) => {
				const off = s.client.on((e) => {
					if (e.type === 'restarted') {
						off()
						resolve()
					}
				})
			})
			for (let i = 0; i < 20; i++) send()
			// Every update durable, counted before a flush compacts the log: each seq once.
			await s.durable(60)
			const rows = (await s.sql(
				'SELECT count(*), min(seq), max(seq) FROM doc_update WHERE scene_id = ?',
				[s.sceneId],
			)) as [[number, number, number]]
			await s.client.flush()
			const [doc] = await s.client.openDocs([s.sceneId])
			const text = doc ? h.storedText(doc) : null
			await s.client.close()
			return {
				pendingCode,
				restartMs,
				restarted: s.events.filter((e) => e.type === 'restarted').length,
				lockWaiting: s.events.some((e) => e.type === 'lock-waiting'),
				held: held.size,
				lastSeq: doc?.lastSeq,
				textOk: text === s.typist.text(),
				rows: rows[0],
				spawned: s.spawned(),
			}
		})
		expect(result).toMatchObject({
			pendingCode: 'io',
			restarted: 2,
			lockWaiting: false,
			held: 0,
			lastSeq: 60,
			textOk: true,
			spawned: 3,
			rows: [60, 1, 60],
		})
	})

	test('a tab waiting for the project does not get it while this tab restarts', async ({
		page,
		context,
	}) => {
		await page.evaluate(async () => {
			const s = await window.harness.session('shared', { create: 'Shared' })
			await s.durable(s.type(10))
		})
		const second = await context.newPage()
		await openHarness(second)
		await second.evaluate(() => {
			const c = window.harness.harnessClient()
			const w = window as unknown as { opened: boolean; waiting: () => boolean }
			w.opened = false
			w.waiting = () => c.events.some((e) => e.type === 'lock-waiting')
			c.client.open({ projectId: 'shared' }).then(() => {
				w.opened = true
			})
		})
		await second.waitForFunction(() => (window as unknown as { waiting: () => boolean }).waiting())
		const first = await page.evaluate(async () => {
			const s = window.harness.s
			if (!s) throw new Error('no session')
			await s.client.restart()
			await s.durable(s.type(10))
			return {
				lockWaiting: s.events.some((e) => e.type === 'lock-waiting'),
				restarted: s.events.filter((e) => e.type === 'restarted').length,
			}
		})
		expect(first).toEqual({ lockWaiting: false, restarted: 1 })
		expect(await second.evaluate(() => (window as unknown as { opened: boolean }).opened)).toBe(
			false,
		)
		await page.evaluate(() => window.harness.s?.client.close())
		await second.waitForFunction(() => (window as unknown as { opened: boolean }).opened)
	})

	test('three failed commits restart the worker; three more stop it', async ({ page }) => {
		const result = await page.evaluate(async () => {
			const h = window.harness
			const s = await h.session('p1', { create: 'F' })
			const wait = (type: string) =>
				new Promise<void>((resolve) => {
					if (s.events.some((e) => e.type === type)) return resolve()
					const off = s.client.on((e) => {
						if (e.type === type) {
							off()
							resolve()
						}
					})
				})
			await s.debug('fail-commits', 3)
			const u = s.typist.next()
			s.client.appendUpdate(s.sceneId, u.seq, u.bytes)
			await wait('restarted')
			await s.debug('fail-commits', 3)
			// The SceneStore re-sends what is not durable.
			s.client.appendUpdate(s.sceneId, u.seq, u.bytes)
			await wait('stopped')
			const code = await s.client.getMeta().then(
				() => 'resolved',
				(e) => (e as { code: string }).code,
			)
			return {
				errors: s.events
					.filter((e) => e.type === 'write-error')
					.map((e) => (e.type === 'write-error' ? e.attempts : 0)),
				stopped: s.events.find((e) => e.type === 'stopped'),
				code,
			}
		})
		expect(result.errors).toEqual([1, 2, 3, 1, 2, 3])
		expect(result.stopped).toMatchObject({ type: 'stopped', error: { code: 'io' } })
		expect(result.code).toBe('io')
	})
})
