// The snapshot handlers and the automatic rule, over Bun's SQLite (docs/specs/11-snapshots.md,
// criteria 1, 2, 3 and 9).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { stateFromDoc } from '../../model/convert'
import { keyBetween } from '../../model/order'
import { prose } from '../../model/prose'
import type { NodeRow } from '../../model/types'
import type { SnapshotKind, SnapshotMeta, StoredDoc } from '../protocol'
import { LockTable, type NodeEnv, nodeEnv } from './testing/node-env'
import { createProject, durableSeq, FAST, node, startWorker, type TestWorker } from './testing/run'
import { storedText, Typist } from './testing/typist'

const MINUTE = 60 * 1000
const T0 = new Date(2026, 5, 1, 12).getTime()

let root: string
let env: NodeEnv
let workers: TestWorker[]

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'fjader-11-'))
	env = nodeEnv(root, new LockTable())
	env.clock.now = T0
	workers = []
})

afterEach(async () => {
	for (const t of workers) if (t.worker.session()) await t.call('close').catch(() => {})
	rmSync(root, { recursive: true, force: true })
})

function start(options = FAST): TestWorker {
	const t = startWorker(env, options)
	workers.push(t)
	return t
}

const list = (t: TestWorker, sceneId: string) => t.call<SnapshotMeta[]>('listSnapshots', sceneId)
const stateOf = async (t: TestWorker, id: string) =>
	(await t.call<{ state: Uint8Array }>('getSnapshot', id)).state

/** Types, waits until it is stored, and ends the sitting: the scene is closed (compacted). */
async function sitting(t: TestWorker, typist: Typist, text: string, reopen = true) {
	const update = typist.type(text)
	t.append(typist.sceneId, update.seq, update.bytes)
	await t.until((e) => e.type === 'durable' && e.sceneId === typist.sceneId && e.seq >= update.seq)
	t.closeDoc(typist.sceneId)
	await t.idle()
	if (reopen) await t.call('openDocs', [typist.sceneId])
}

describe('createSnapshot', () => {
	test('1: the state is the scene as it is, including updates still in the log', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc)
		for (const word of ['one ', 'two ', 'three ']) {
			const u = typist.type(word)
			t.append(scene.id, u.seq, u.bytes)
		}
		const meta = await t.call<SnapshotMeta>('createSnapshot', scene.id, 'manual', ' Draft one ')
		expect(meta).toMatchObject({ sceneId: scene.id, kind: 'manual', name: 'Draft one', words: 3 })
		const got = await t.call<{ meta: SnapshotMeta; state: Uint8Array }>('getSnapshot', meta.id)
		expect(got.meta).toEqual(meta)
		expect(storedText({ state: got.state, updates: [] })).toBe('one two three ')
		const [row] = await t.db().all('SELECT bytes FROM snapshot WHERE id = ?', [meta.id])
		expect(Number(row?.[0])).toBe(got.state.byteLength)
	})

	test('lists newest first without states; renames, clears a name and deletes', async () => {
		const t = start()
		const { scene } = await createProject(t)
		const a = await t.call<SnapshotMeta>('createSnapshot', scene.id, 'manual')
		env.clock.now = T0 + MINUTE
		const b = await t.call<SnapshotMeta>('createSnapshot', scene.id, 'pre-restore')
		expect((await list(t, scene.id)).map((s) => s.id)).toEqual([b.id, a.id])
		expect(a.name).toBeNull()
		await t.call('renameSnapshot', a.id, 'Keeper')
		expect((await list(t, scene.id))[1]?.name).toBe('Keeper')
		await t.call('renameSnapshot', a.id, '  ')
		expect((await list(t, scene.id))[1]?.name).toBeNull()
		await t.call('deleteSnapshot', a.id)
		expect((await list(t, scene.id)).map((s) => s.id)).toEqual([b.id])
		await expect(t.call('getSnapshot', a.id)).rejects.toMatchObject({ code: 'not-found' })
		await expect(t.call('renameSnapshot', a.id, 'x')).rejects.toMatchObject({ code: 'not-found' })
		await expect(t.call('createSnapshot', 'nope', 'manual')).rejects.toMatchObject({
			code: 'not-found',
		})
		await expect(t.call('createSnapshot', scene.id, 'weird')).rejects.toMatchObject({
			code: 'invalid',
		})
	})

	test('9: deleting a scene for good deletes its snapshots', async () => {
		const t = start()
		const { scene } = await createProject(t)
		const other = node({ id: 'other', kind: 'scene', ord: keyBetween(scene.ord, null) })
		await t.call('createNodes', [other])
		await t.call('createSnapshot', scene.id, 'manual')
		await t.call('createSnapshot', other.id, 'manual')
		await t.call('purgeNodes', [scene.id])
		const rows = await t.db().all('SELECT scene_id FROM snapshot')
		expect(rows.map((r) => r[0])).toEqual([other.id])
	})
})

describe('automatic rule', () => {
	/** A scene with some words, its sitting ended and a new one begun. */
	async function prepared(t: TestWorker) {
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc)
		await sitting(t, typist, 'Once upon a time. ')
		return { scene, typist }
	}
	const autos = async (t: TestWorker, sceneId: string) =>
		(await list(t, sceneId)).filter((s) => s.kind === 'auto')

	test('2: one snapshot for the first update of a sitting, none for the second', async () => {
		const t = start()
		const { scene, typist } = await prepared(t)
		expect(await list(t, scene.id)).toEqual([]) // the first sitting had no words yet
		await sitting(t, typist, 'And then ', false)
		const [auto] = await autos(t, scene.id)
		expect(auto).toMatchObject({ kind: 'auto', name: null, words: 4 })
		// The snapshot is the scene as it was before the update.
		expect(storedText({ state: await stateOf(t, auto?.id as string), updates: [] })).toBe(
			'Once upon a time. ',
		)
		// A second update in the same sitting: none, even long after.
		env.clock.now = T0 + 120 * MINUTE
		const more = typist.type('more ')
		t.append(scene.id, more.seq, more.bytes)
		await t.until((e) => e.type === 'durable' && e.seq >= more.seq)
		expect(await autos(t, scene.id)).toHaveLength(1)
	})

	test('2: none when the newest snapshot is 10 or 30 minutes old, one when it is 31', async () => {
		const t = start()
		const { scene, typist } = await prepared(t)
		await t.call('createSnapshot', scene.id, 'manual')
		env.clock.now = T0 + 10 * MINUTE
		await sitting(t, typist, 'ten minutes later ')
		expect(await autos(t, scene.id)).toHaveLength(0)
		env.clock.now = T0 + 30 * MINUTE
		await sitting(t, typist, 'thirty minutes later ')
		expect(await autos(t, scene.id)).toHaveLength(0)
		env.clock.now = T0 + 31 * MINUTE // the manual snapshot is still the newest
		await sitting(t, typist, 'thirty-one minutes later ', false)
		const found = await autos(t, scene.id)
		expect(found).toHaveLength(1)
		expect(found[0]?.createdAt).toBe(T0 + 31 * MINUTE)
	})

	test('2: none for a scene with no words', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc)
		await sitting(t, typist, '   ', false)
		expect(await list(t, scene.id)).toEqual([])
	})

	test('2: none when the stored state equals the newest snapshot', async () => {
		const t = start()
		const { scene, typist } = await prepared(t)
		await t.call('createSnapshot', scene.id, 'manual')
		env.clock.now = T0 + 31 * MINUTE
		await t.call('openDocs', [scene.id])
		await sitting(t, typist, 'next ', false)
		// The only snapshot is the manual one, taken before the update; the state equalled it.
		expect((await list(t, scene.id)).map((s) => s.kind)).toEqual(['manual'])
	})

	test('a read for an export or a backup does not start a new sitting', async () => {
		const t = start()
		const { scene, typist } = await prepared(t)
		const first = typist.type('first edit ') // takes the one automatic snapshot
		t.append(scene.id, first.seq, first.bytes)
		await t.until((e) => e.type === 'durable' && e.seq >= first.seq)
		expect(await autos(t, scene.id)).toHaveLength(1)
		// Much later the scene is still open; an export reads it again.
		env.clock.now = T0 + 5 * 60 * MINUTE
		await t.call('openDocs', [scene.id])
		await t.call('openDocs', [scene.id])
		const u = typist.type('mid-sitting ')
		t.append(scene.id, u.seq, u.bytes)
		await t.until((e) => e.type === 'durable' && e.seq >= u.seq)
		expect(await autos(t, scene.id)).toHaveLength(1)
		// Closed and opened again, it is a new sitting.
		t.closeDoc(scene.id)
		await t.call('openDocs', [scene.id])
		const v = typist.type('next day ')
		t.append(scene.id, v.seq, v.bytes)
		await t.until((e) => e.type === 'durable' && e.seq >= v.seq)
		expect(await autos(t, scene.id)).toHaveLength(2)
	})

	test('the snapshot and the update are stored together', async () => {
		const t = start()
		const { scene, typist } = await prepared(t)
		let failing = true
		t.faults.failStatement = (sql) => failing && sql.startsWith('INSERT INTO doc_update')
		const u = typist.type('x ')
		t.append(scene.id, u.seq, u.bytes)
		await t.until((e) => e.type === 'write-error' && e.sceneId === scene.id)
		// The update did not go in, so neither did the snapshot taken before it.
		expect(await autos(t, scene.id)).toHaveLength(0)
		failing = false
		await t.until((e) => e.type === 'durable' && e.seq >= u.seq)
		expect(await autos(t, scene.id)).toHaveLength(1)
		expect(durableSeq(t.events, scene.id)).toBeGreaterThanOrEqual(u.seq)
	})

	test('a snapshot that cannot be stored does not stop the update being stored', async () => {
		const t = start()
		const { scene, typist } = await prepared(t)
		t.faults.failStatement = (sql) => (sql.startsWith('INSERT INTO snapshot') ? 'full' : false)
		const u = typist.type('x ')
		t.append(scene.id, u.seq, u.bytes)
		await t.until((e) => e.type === 'durable' && e.seq >= u.seq)
		expect(await autos(t, scene.id)).toHaveLength(0)
		t.faults.failStatement = (sql) => sql.startsWith('INSERT INTO snapshot')
		t.closeDoc(scene.id)
		await t.call('openDocs', [scene.id])
		const v = typist.type('y ')
		t.append(scene.id, v.seq, v.bytes)
		await t.until((e) => e.type === 'durable' && e.seq >= v.seq)
		expect(await autos(t, scene.id)).toHaveLength(0)
	})
})

describe('retention in the worker', () => {
	test('3: manual snapshots survive 40 automatic ones; no scene keeps more than 30', async () => {
		const t = start()
		const { scene } = await createProject(t)
		for (let i = 0; i < 5; i++) await t.call('createSnapshot', scene.id, 'manual', `m${i}`)
		for (let day = 40; day >= 0; day--) {
			env.clock.now = T0 - day * 24 * 60 * MINUTE
			await t.call('createSnapshot', scene.id, 'auto')
		}
		const all = await list(t, scene.id)
		const kinds = (k: SnapshotKind) => all.filter((s) => s.kind === k)
		expect(kinds('manual')).toHaveLength(5)
		expect(kinds('auto')).toHaveLength(30)
	})

	test('3: the project cap deletes the oldest non-manual snapshots, never a scene’s newest', async () => {
		const cap = 1_000_000
		const t = start({ ...FAST, snapshotCapBytes: cap })
		const { scene } = await createProject(t)
		const text = 'word '.repeat(6000) // about 30 kB of text
		const scenes: NodeRow[] = [scene]
		let ord = scene.ord
		for (let i = 0; i < 24; i++) {
			ord = keyBetween(ord, null)
			const doc = prose.schema.node('doc', null, [
				prose.schema.node('paragraph', null, [prose.schema.text(`${text}${i}`)]),
			])
			const row = node({ id: `s${i}`, kind: 'scene', ord, words: 6000 })
			scenes.push(row)
			await t.call('createNodes', [{ ...row, state: stateFromDoc(doc) }])
		}
		const manual = await t.call<SnapshotMeta>('createSnapshot', 's0', 'manual')
		// Two snapshots of each scene, the older ones first: about 1.4 MB in all.
		for (const round of [0, 1]) {
			for (const [i, row] of scenes.slice(1).entries()) {
				env.clock.now = T0 + (round * 100 + i) * MINUTE
				await t.call('createSnapshot', row.id, 'pre-merge')
			}
		}
		const rows = await t
			.db()
			.all("SELECT id, scene_id, created_at, bytes FROM snapshot WHERE kind != 'manual'")
		const total = rows.reduce((sum, r) => sum + Number(r[3]), 0)
		expect(total).toBeLessThanOrEqual(cap)
		expect(rows.length).toBeLessThan(48)
		// Every scene keeps its newest; what was deleted was older than everything that stayed
		// among the second-newest ones.
		const bySceneNewest = new Map<string, number>()
		for (const r of rows) {
			bySceneNewest.set(
				r[1] as string,
				Math.max(bySceneNewest.get(r[1] as string) ?? 0, Number(r[2])),
			)
		}
		expect(bySceneNewest.size).toBe(24)
		for (const row of scenes.slice(1)) {
			const i = scenes.indexOf(row) - 1
			expect(bySceneNewest.get(row.id)).toBe(T0 + (100 + i) * MINUTE)
		}
		const keptOlder = rows.filter((r) => Number(r[2]) < T0 + 100 * MINUTE).map((r) => Number(r[2]))
		const goneOlder = 24 - keptOlder.length
		// The oldest were deleted first: the survivors of the first round are the newest of it.
		expect(keptOlder.sort((a, b) => a - b)).toEqual(
			Array.from({ length: keptOlder.length }, (_, k) => T0 + (goneOlder + k) * MINUTE),
		)
		expect((await list(t, 's0')).map((s) => s.id)).toContain(manual.id)
	})
})

describe('the cap and a scene’s newest', () => {
	test('3: a scene’s only snapshot stays even when the cap cannot be met without it', async () => {
		const t = start({ ...FAST, snapshotCapBytes: 100_000 })
		const { scene } = await createProject(t)
		let ord = scene.ord
		const ids = [scene.id]
		for (let i = 0; i < 5; i++) {
			ord = keyBetween(ord, null)
			const doc = prose.schema.node('doc', null, [
				prose.schema.node('paragraph', null, [prose.schema.text('word '.repeat(6000) + i)]),
			])
			const row = node({ id: `n${i}`, kind: 'scene', ord, words: 6000 })
			ids.push(row.id)
			await t.call('createNodes', [{ ...row, state: stateFromDoc(doc) }])
			env.clock.now = T0 + i * MINUTE
			await t.call('createSnapshot', row.id, 'auto')
		}
		const rows = await t.db().all('SELECT scene_id, bytes FROM snapshot')
		expect(rows.reduce((sum, r) => sum + Number(r[1]), 0)).toBeGreaterThan(100_000)
		expect(rows.map((r) => r[0]).sort()).toEqual(ids.slice(1).sort())
	})
})

describe('stored documents', () => {
	test('a snapshot of a scene read back is a valid document', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc)
		const u = typist.type('hello')
		t.append(scene.id, u.seq, u.bytes)
		const meta = await t.call<SnapshotMeta>('createSnapshot', scene.id, 'manual')
		const [again] = await t.call<StoredDoc[]>('openDocs', [scene.id])
		expect(storedText({ state: await stateOf(t, meta.id), updates: [] })).toBe(
			storedText(again as StoredDoc),
		)
	})
})
