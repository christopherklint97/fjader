// The write path, compaction and changed_since_backup (docs/specs/03-storage-worker.md,
// criteria 1 to 7 and 20), over Bun's SQLite.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { docFromYdoc } from '../../model/convert'
import { keyBetween } from '../../model/order'
import { prose } from '../../model/prose'
import { plainText, statsOf } from '../../model/text'
import type { NodeRow } from '../../model/types'
import type { StoredDoc } from '../protocol'
import { localDay } from './env'
import { LockTable, type NodeEnv, nodeEnv } from './testing/node-env'
import { createProject, durableSeq, FAST, node, startWorker, type TestWorker } from './testing/run'
import { storedText, Typist } from './testing/typist'

let root: string
let locks: LockTable
let env: NodeEnv
let workers: TestWorker[]

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'fjader-03-'))
	locks = new LockTable()
	env = nodeEnv(root, locks)
	workers = []
})

afterEach(async () => {
	for (const t of workers) {
		if (t.worker.session()) await t.call('close').catch(() => {})
	}
	rmSync(root, { recursive: true, force: true })
})

function start(options = FAST): TestWorker {
	const t = startWorker(env, options)
	workers.push(t)
	return t
}

async function rows(t: TestWorker, sql: string, params: (string | number)[] = []) {
	return t.db().all(sql, params)
}

async function logCount(t: TestWorker, sceneId: string): Promise<number> {
	const r = await rows(t, 'SELECT count(*) FROM doc_update WHERE scene_id = ?', [sceneId])
	return Number(r[0]?.[0])
}

async function addScene(t: TestWorker, after: NodeRow, id: string): Promise<NodeRow> {
	const scene = node({ id, kind: 'scene', ord: keyBetween(after.ord, null) })
	await t.call('createNodes', [scene])
	return scene
}

async function changed(t: TestWorker): Promise<number> {
	const r = await rows(t, "SELECT value FROM meta WHERE key = 'changed_since_backup'")
	return Number(r[0]?.[0])
}

describe('write path', () => {
	test('1: 1,000 updates survive close and reopen', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc, 7)
		for (let i = 0; i < 1000; i++) {
			const u = typist.next()
			t.append(scene.id, u.seq, u.bytes)
			if (i % 100 === 99) await Bun.sleep(1)
		}
		await t.until((e) => e.type === 'durable' && e.seq === 1000, 10_000)
		await t.call('close')

		const again = start()
		await again.open({ projectId: 'p1' })
		const [stored] = await again.call<StoredDoc[]>('openDocs', [scene.id])
		expect(stored?.lastSeq).toBe(1000)
		expect(storedText(stored as StoredDoc)).toBe(typist.text())
		expect(typist.text().length).toBeGreaterThan(1000)
	})

	test('2: durable only after the commit; succeeds later without a re-send', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc)
		t.faults.failCommits = 2
		const u = typist.type('hello')
		t.append(scene.id, u.seq, u.bytes)
		await t.until((e) => e.type === 'write-error' && e.attempts === 1)
		expect(t.events.some((e) => e.type === 'durable')).toBe(false)
		await t.until((e) => e.type === 'durable' && e.sceneId === scene.id && e.seq === 1)
		const errors = t.events.filter((e) => e.type === 'write-error')
		expect(errors.map((e) => e.type === 'write-error' && [e.attempts, e.sceneId])).toEqual([
			[1, undefined],
			[2, undefined],
		])
		const durableAt = t.events.findIndex((e) => e.type === 'durable')
		const lastError = t.events.findLastIndex((e) => e.type === 'write-error')
		expect(durableAt).toBeGreaterThan(lastError)
		expect(await logCount(t, scene.id)).toBe(1)
	})

	test('3: a repeated sequence number is stored once; different bytes are invalid', async () => {
		const t = start({ ...FAST, batchMs: 50 })
		const { scene, doc } = await createProject(t)
		const other = await addScene(t, scene, 'scene-2')
		const typist = new Typist(scene.id, doc)
		const u1 = typist.type('one ')
		t.append(scene.id, u1.seq, u1.bytes)
		t.append(scene.id, u1.seq, u1.bytes)
		await t.until((e) => e.type === 'durable' && e.seq === 1)
		expect(await logCount(t, scene.id)).toBe(1)

		// Again in a later batch: durable again, nothing new stored.
		t.events.length = 0
		t.append(scene.id, u1.seq, u1.bytes)
		await t.until((e) => e.type === 'durable' && e.seq === 1)
		expect(await logCount(t, scene.id)).toBe(1)

		// After compaction has folded it in.
		t.closeDoc(scene.id)
		await t.idle()
		expect(await logCount(t, scene.id)).toBe(0)
		t.events.length = 0
		t.append(scene.id, u1.seq, u1.bytes)
		await t.until((e) => e.type === 'durable' && e.seq === 1)
		expect(await logCount(t, scene.id)).toBe(0)

		// Different bytes under a stored sequence number.
		const u2 = typist.type('two ')
		t.append(scene.id, u2.seq, u2.bytes)
		await t.until((e) => e.type === 'durable' && e.seq === 2)
		t.events.length = 0
		const otherTypist = new Typist(other.id)
		const o1 = otherTypist.type('elsewhere')
		const forged = typist.type('three ').bytes
		t.append(scene.id, u2.seq, forged)
		t.append(other.id, o1.seq, o1.bytes)
		const error = await t.until((e) => e.type === 'write-error')
		expect(error).toMatchObject({ error: { code: 'invalid' }, sceneId: scene.id })
		await t.until((e) => e.type === 'durable' && e.sceneId === other.id && e.seq === 1)
		expect(t.events.some((e) => e.type === 'durable' && e.sceneId === scene.id)).toBe(false)
		const stored = await rows(t, 'SELECT bytes FROM doc_update WHERE scene_id = ?', [scene.id])
		expect(stored.length).toBe(1)
		expect(new Uint8Array(stored[0]?.[0] as Uint8Array)).toEqual(new Uint8Array(u2.bytes))
	})

	test('4: purge commits the queue first; later updates are discarded', async () => {
		const t = start({ ...FAST, batchMs: 60_000 })
		const { scene, doc } = await createProject(t)
		const other = await addScene(t, scene, 'scene-2')
		const typist = new Typist(scene.id, doc)
		const u1 = typist.type('before the purge')
		t.append(scene.id, u1.seq, u1.bytes)
		let batches = 0
		const purge = t.call('purgeNodes', [scene.id]).then(() => {
			batches = t.events.filter((e) => e.type === 'durable').length
		})
		await purge
		expect(batches).toBe(1)
		expect(t.events).toContainEqual({ type: 'durable', sceneId: scene.id, seq: 1 })
		expect(await rows(t, 'SELECT * FROM node WHERE id = ?', [scene.id])).toEqual([])
		expect(await rows(t, 'SELECT * FROM doc_update WHERE scene_id = ?', [scene.id])).toEqual([])

		t.events.length = 0
		const u2 = typist.type(' after')
		t.append(scene.id, u2.seq, u2.bytes)
		const o1 = new Typist(other.id).type('kept')
		t.append(other.id, o1.seq, o1.bytes)
		await t.call('flush')
		expect(t.events).toContainEqual({ type: 'discarded', sceneId: scene.id, seq: 2 })
		expect(t.events).toContainEqual({ type: 'durable', sceneId: other.id, seq: 1 })
		expect(t.events.some((e) => e.type === 'write-error')).toBe(false)
	})

	test("5: one scene's failure leaves the others durable; only it is retried", async () => {
		const t = start({ ...FAST, batchMs: 50 })
		const { scene: a, doc } = await createProject(t)
		const b = await addScene(t, a, 'scene-b')
		const inserts: string[] = []
		let failures = 2
		t.faults.failStatement = (sql, params) => {
			if (!sql.startsWith('INSERT INTO doc_update')) return false
			inserts.push(String(params[0]))
			if (params[0] === a.id && failures > 0) {
				failures--
				return true
			}
			return false
		}
		const ua = new Typist(a.id, doc).type('alpha')
		const ub = new Typist(b.id).type('beta')
		t.append(a.id, ua.seq, ua.bytes)
		t.append(b.id, ub.seq, ub.bytes)
		await t.until((e) => e.type === 'durable' && e.sceneId === b.id)
		const error = await t.until((e) => e.type === 'write-error')
		expect(error).toMatchObject({ sceneId: a.id, attempts: 1 })
		await t.until((e) => e.type === 'durable' && e.sceneId === a.id, 5000)
		expect(inserts.filter((id) => id === b.id)).toEqual([b.id])
		expect(inserts.filter((id) => id === a.id).length).toBe(3)
		expect(t.events.filter((e) => e.type === 'write-error').length).toBe(2)
		expect(await logCount(t, a.id)).toBe(1)
		expect(await logCount(t, b.id)).toBe(1)
	})

	test('invalid, then a later seq: refused until the scene is opened again, never past a gap', async () => {
		const t = start({ ...FAST, batchMs: 30 })
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc)
		const u1 = typist.type('one ')
		t.append(scene.id, u1.seq, u1.bytes)
		await t.until((e) => e.type === 'durable' && e.seq === 1)
		const u2 = typist.type('two ')
		const u3 = typist.type('three ')
		t.events.length = 0
		t.append(scene.id, u1.seq, u2.bytes) // forged: other bytes under seq 1
		t.append(scene.id, u2.seq, u2.bytes)
		t.append(scene.id, u3.seq, u3.bytes)
		await t.until((e) => e.type === 'write-error')
		t.events.length = 0
		const u4 = typist.type('four ')
		t.append(scene.id, u4.seq, u4.bytes)
		await t.until((e) => e.type === 'write-error')
		expect(t.events.some((e) => e.type === 'durable')).toBe(false)
		expect(await rows(t, 'SELECT seq FROM doc_update WHERE scene_id = ?', [scene.id])).toEqual([
			[1],
		])

		// Opened again, the scene takes updates that follow what is stored, and refuses a gap.
		await t.call('openDocs', [scene.id])
		t.events.length = 0
		t.append(scene.id, u4.seq, u4.bytes)
		const gap = await t.until((e) => e.type === 'write-error')
		expect(gap).toMatchObject({ error: { code: 'invalid' }, sceneId: scene.id })
		await t.call('openDocs', [scene.id])
		t.events.length = 0
		for (const u of [u2, u3, u4]) t.append(scene.id, u.seq, u.bytes)
		await t.until((e) => e.type === 'durable' && e.seq === 4)
		expect(t.events.some((e) => e.type === 'write-error')).toBe(false)
	})

	test('bytes that are not a document update are invalid and never stored', async () => {
		const t = start({ ...FAST, batchMs: 30 })
		const { scene } = await createProject(t)
		t.append(scene.id, 1, new Uint8Array([1, 2, 3]))
		const error = await t.until((e) => e.type === 'write-error')
		expect(error).toMatchObject({ error: { code: 'invalid' }, sceneId: scene.id })
		expect(await logCount(t, scene.id)).toBe(0)
	})

	test('an update sent after createNodes is stored, though a commit was waiting in the chain', async () => {
		// A request that waits inside the chain until released.
		let release = () => {}
		let gate: Promise<void> | null = null
		env.wrap = (db) => ({
			...db,
			async all(sql, params) {
				if (gate && sql.includes('FROM meta')) {
					const waiting = gate
					gate = null
					await waiting
				}
				return db.all(sql, params)
			},
		})
		const t = start({ ...FAST, batchMs: 1 })
		const { scene, doc } = await createProject(t)
		gate = new Promise<void>((resolve) => {
			release = resolve
		})
		const meta = t.call('getMeta')
		const ua = new Typist(scene.id, doc).type('busy')
		t.append(scene.id, ua.seq, ua.bytes)
		await Bun.sleep(20) // the commit timer has fired; its commit waits behind getMeta
		const created = node({ id: 'scene-new', kind: 'scene', ord: keyBetween(scene.ord, null) })
		const create = t.call('createNodes', [created])
		const ub = new Typist(created.id).type('new scene')
		t.append(created.id, ub.seq, ub.bytes)
		release()
		await Promise.all([meta, create])
		await t.call('flush')
		expect(t.events).toContainEqual({ type: 'durable', sceneId: scene.id, seq: 1 })
		expect(t.events).toContainEqual({ type: 'durable', sceneId: created.id, seq: 1 })
		expect(t.events.some((e) => e.type === 'discarded')).toBe(false)
	})

	test('appendUpdates: a change across scenes is queued in one step and committed in one transaction', async () => {
		let batches = 0
		const t = start({ ...FAST, batchMs: 0, onBatch: () => batches++ })
		const { scene: a, doc } = await createProject(t)
		const b = await addScene(t, a, 'scene-b')
		const c = await addScene(t, b, 'scene-c')
		const typists = [new Typist(a.id, doc), new Typist(b.id), new Typist(c.id)]
		const before = batches
		t.appendMany(
			typists.flatMap((typist) => {
				const u = typist.type('changed')
				return [{ sceneId: typist.sceneId, seq: u.seq, bytes: u.bytes }]
			}),
		)
		for (const scene of [a, b, c]) {
			await t.until((e) => e.type === 'durable' && e.sceneId === scene.id && e.seq === 1)
		}
		expect(batches - before).toBe(1)
		for (const scene of [a, b, c]) expect(await logCount(t, scene.id)).toBe(1)
	})

	test('SQLITE_FULL that rolls back the whole batch reports quota and stores no scene alone', async () => {
		const t = start({ ...FAST, batchMs: 30 })
		const { scene: a, doc } = await createProject(t)
		const b = await addScene(t, a, 'scene-b')
		let full = 1
		t.faults.failStatement = (sql, params) => {
			if (sql.startsWith('INSERT INTO doc_update') && params[0] === a.id && full > 0) {
				full--
				return 'full'
			}
			return false
		}
		const ua = new Typist(a.id, doc).type('alpha')
		const ub = new Typist(b.id).type('beta')
		t.append(a.id, ua.seq, ua.bytes)
		t.append(b.id, ub.seq, ub.bytes)
		const error = await t.until((e) => e.type === 'write-error')
		expect(error).toMatchObject({ error: { code: 'quota' }, attempts: 1 })
		expect(error).not.toHaveProperty('sceneId')
		expect(t.events.some((e) => e.type === 'durable')).toBe(false)
		await t.until((e) => e.type === 'durable' && e.sceneId === a.id)
		await t.until((e) => e.type === 'durable' && e.sceneId === b.id)
		expect(await logCount(t, a.id)).toBe(1)
		expect(await logCount(t, b.id)).toBe(1)
	})
})

describe('compaction', () => {
	async function expectCompacted(t: TestWorker, typist: Typist) {
		expect(await logCount(t, typist.sceneId)).toBe(0)
		const state = await rows(t, 'SELECT seq FROM doc_state WHERE scene_id = ?', [typist.sceneId])
		expect(Number(state[0]?.[0])).toBe(typist.seq)
		const doc = docFromYdoc(typist.ydoc, prose)
		const text = await rows(t, 'SELECT body FROM doc_text WHERE scene_id = ?', [typist.sceneId])
		expect(text[0]?.[0]).toBe(plainText(doc))
		const stats = await rows(t, 'SELECT words, chars, blocks FROM node WHERE id = ?', [
			typist.sceneId,
		])
		const expected = statsOf(doc)
		expect(stats[0]).toEqual([expected.words, expected.chars, expected.blocks])
		expect(t.events).toContainEqual({ type: 'scene-stats', sceneId: typist.sceneId, ...expected })
	}

	test('6a: at 200 updates', async () => {
		const t = start({ ...FAST, batchMs: 30 })
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc, 3)
		for (let i = 0; i < 199; i++) {
			const u = typist.next()
			t.append(scene.id, u.seq, u.bytes)
		}
		await t.until((e) => e.type === 'durable' && e.seq === 199)
		expect(await logCount(t, scene.id)).toBe(199)
		const u = typist.next()
		t.append(scene.id, u.seq, u.bytes)
		await t.until((e) => e.type === 'scene-stats')
		await expectCompacted(t, typist)
	})

	test('6b: at 32 KB', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc)
		const u1 = typist.type('x'.repeat(20_000))
		t.append(scene.id, u1.seq, u1.bytes)
		await t.until((e) => e.type === 'durable' && e.seq === 1)
		expect(await logCount(t, scene.id)).toBe(1)
		const u2 = typist.type(` ${'y'.repeat(14_000)}`)
		t.append(scene.id, u2.seq, u2.bytes)
		await t.until((e) => e.type === 'scene-stats')
		await expectCompacted(t, typist)
	})

	test('6c: on closeDoc', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc, 5)
		for (let i = 0; i < 20; i++) {
			const u = typist.next()
			t.append(scene.id, u.seq, u.bytes)
		}
		t.closeDoc(scene.id)
		await t.idle()
		await expectCompacted(t, typist)
	})

	test('6d: on flush', async () => {
		const t = start({ ...FAST, batchMs: 60_000 })
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc, 9)
		for (let i = 0; i < 20; i++) {
			const u = typist.next()
			t.append(scene.id, u.seq, u.bytes)
		}
		await t.call('flush')
		expect(durableSeq(t.events, scene.id)).toBe(20)
		await expectCompacted(t, typist)
	})

	test("7: daily_words starts a new day at the previous day's total", async () => {
		const day1 = new Date(2026, 5, 1, 23, 50).getTime()
		const day2 = new Date(2026, 5, 2, 0, 10).getTime()
		env.clock.now = day1
		const t = start()
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc)
		let u = typist.type('one two three')
		t.append(scene.id, u.seq, u.bytes)
		await t.call('flush')
		expect(await rows(t, 'SELECT day, start_words, end_words FROM daily_words')).toEqual([
			[localDay(day1), 0, 3],
		])

		env.clock.now = day2
		u = typist.type(' four five')
		t.append(scene.id, u.seq, u.bytes)
		await t.call('flush')
		u = typist.type(' six')
		t.append(scene.id, u.seq, u.bytes)
		await t.call('flush')
		expect(
			await rows(t, 'SELECT day, start_words, end_words FROM daily_words ORDER BY day'),
		).toEqual([
			[localDay(day1), 0, 3],
			[localDay(day2), 3, 6],
		])
	})
})

describe('changed_since_backup (20)', () => {
	async function reset(t: TestWorker) {
		await t.db().run("UPDATE meta SET value = 0 WHERE key = 'changed_since_backup'")
	}

	test('every change sets it; last_position and compaction do not', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		expect(await changed(t)).toBe(0)
		const typist = new Typist(scene.id, doc)
		const folder = node({ id: 'folder-1', kind: 'folder', ord: keyBetween(scene.ord, null) })

		const ops: [string, () => Promise<unknown>][] = [
			[
				'text update',
				async () => {
					const u = typist.type('words')
					t.append(scene.id, u.seq, u.bytes)
					await t.until((e) => e.type === 'durable' && e.seq === u.seq)
				},
			],
			['createNodes', () => t.call('createNodes', [folder])],
			['updateNode', () => t.call('updateNode', folder.id, { title: 'Part one' })],
			['moveNode', () => t.call('moveNode', scene.id, folder.id, 'a0')],
			['trashNode', () => t.call('trashNode', scene.id)],
			['restoreNode', () => t.call('restoreNode', scene.id)],
		]
		for (const [name, op] of ops) {
			await reset(t)
			await op()
			expect([name, await changed(t)]).toEqual([name, 1])
		}

		// Compaction folds an update that is already stored: no change.
		await reset(t)
		t.closeDoc(scene.id)
		await t.idle()
		expect(await logCount(t, scene.id)).toBe(0)
		expect(await changed(t)).toBe(0)

		await t.call('setMeta', { lastPosition: { sceneId: scene.id, offset: 3 } })
		expect(await changed(t)).toBe(0)

		await t.call('purgeNodes', [folder.id])
		expect(await changed(t)).toBe(1)
		expect(await rows(t, 'SELECT count(*) FROM node')).toEqual([[0]])
	})
})
