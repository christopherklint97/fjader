// Backup export, its stamp, the database's figures, the check and the raw project file
// (docs/specs/13-backup.md, criteria 1 to 6 and 10 on the Node side), over Bun's SQLite.
import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { keyBetween } from '../../model/order'
import type { NodeRow, ProjectMeta } from '../../model/types'
import type { BackupExport, StorageError, StoredDoc } from '../protocol'
import { openBunInMemory } from './bun-db'
import type { Db } from './db'
import { latestVersion, MIGRATIONS, type Migration } from './migrate'
import { OBJECTS_1 } from './migrations/001'
import { LockTable, type NodeEnv, nodeEnv } from './testing/node-env'
import { createProject, FAST, node, startWorker, type TestWorker } from './testing/run'
import { storedText, Typist } from './testing/typist'

let root: string
let locks: LockTable
let env: NodeEnv
let workers: TestWorker[]

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'fjader-13-'))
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

function start(options = FAST, on: NodeEnv = env): TestWorker {
	const t = startWorker(on, options)
	workers.push(t)
	return t
}

async function rejection(promise: Promise<unknown>): Promise<StorageError> {
	try {
		await promise
	} catch (error) {
		return error as StorageError
	}
	throw new Error('expected a rejection')
}

/** A registered test migration (criterion 6). */
const addColumn: Migration = {
	version: 2,
	objects: [...OBJECTS_1],
	up: (db: Db) => db.exec("ALTER TABLE node ADD COLUMN colour TEXT NOT NULL DEFAULT ''"),
}

const TABLES = ['meta', 'node', 'doc_state', 'doc_update', 'doc_text', 'snapshot', 'bookmark']

/** Every row of the tables a backup must carry, except the meta rows that differ by design. */
async function content(db: Db): Promise<Record<string, unknown[][]>> {
	const out: Record<string, unknown[][]> = {}
	for (const table of TABLES) {
		const where =
			table === 'meta'
				? " WHERE key NOT IN ('project_id', 'title', 'last_backup_at', 'changed_since_backup')"
				: ''
		out[table] = await db.all(`SELECT * FROM ${table}${where} ORDER BY 1, 2`)
	}
	return out
}

/** A project with a folder, three scenes with text and marks, three snapshots and two
 * bookmarks (the stub handlers of packages 10 and 11 are not built: rows are written directly). */
async function richProject(t: TestWorker): Promise<{ scenes: NodeRow[] }> {
	const { scene, doc } = await createProject(t)
	const folder = node({ id: 'folder', kind: 'folder', ord: keyBetween(scene.ord, null) })
	const second = node({ id: 'second', kind: 'scene', parentId: 'folder', ord: 'a0' })
	const third = node({ id: 'third', kind: 'scene', parentId: 'folder', ord: 'a1', title: 'Three' })
	await t.call('createNodes', [folder, second, third])
	const typists = [new Typist(scene.id, doc, 3), new Typist('second', null, 4)]
	const [, secondDoc] = await t.call<StoredDoc[]>('openDocs', [scene.id, 'second'])
	typists[1] = new Typist('second', secondDoc ?? null, 4)
	for (const typist of typists) {
		for (let i = 0; i < 120; i++) {
			const u = typist.next()
			t.append(typist.sceneId, u.seq, u.bytes)
		}
	}
	await t.call('flush')
	const db = t.db()
	await db.transaction(async () => {
		for (let i = 0; i < 3; i++) {
			await db.run(
				'INSERT INTO snapshot (id, scene_id, created_at, kind, name, words, bytes, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
				[
					`snap-${i}`,
					scene.id,
					1000 + i,
					'manual',
					`Snapshot ${i}`,
					10 + i,
					3,
					new Uint8Array([1, 2, i]),
				],
			)
		}
		for (let i = 0; i < 2; i++) {
			await db.run(
				'INSERT INTO bookmark (id, scene_id, offset, label, created_at) VALUES (?, ?, ?, ?, ?)',
				[`mark-${i}`, i === 0 ? scene.id : 'second', 5 + i, `Mark ${i}`, 2000 + i],
			)
		}
	})
	return { scenes: [scene, second, third] }
}

describe('exportBackup', () => {
	test('1: export, delete, restore: everything comes back under a new id', async () => {
		const t = start()
		await richProject(t)
		const before = await content(t.db())
		const backup = await t.call<BackupExport>('exportBackup')
		await t.call('close')
		await env.removeProject('p1')

		const r = start()
		const meta = await r.open({ projectId: 'restored', importFrom: backup.bytes })
		expect(meta.projectId).toBe('restored')
		const after = await content(r.db())
		expect(after).toEqual(before)
		expect(after.snapshot?.length).toBe(3)
		expect(after.bookmark?.length).toBe(2)
		// The restored tree is the original one.
		const tree = await r.call<NodeRow[]>('loadTree')
		expect(tree.map((n) => n.id).sort()).toEqual(
			(before.node ?? []).map((row) => String(row[0])).sort(),
		)
	})

	test('2: the file opens in a stock SQLite, intact, at the current version, with no log', async () => {
		const t = start()
		await richProject(t)
		const backup = await t.call<BackupExport>('exportBackup')
		const file = path.join(root, 'out.fjader')
		writeFileSync(file, backup.bytes)
		const db = new Database(file, { readonly: true })
		try {
			expect(db.query('PRAGMA integrity_check').values()).toEqual([['ok']])
			expect(db.query('PRAGMA user_version').values()).toEqual([[latestVersion(MIGRATIONS)]])
			for (const table of TABLES) db.query(`SELECT * FROM ${table}`).all()
			expect((db.query('SELECT count(*) FROM snapshot').values()[0] as number[])[0]).toBe(3)
		} finally {
			db.close()
		}
		expect(existsSync(`${file}-wal`)).toBe(false)
		// A rollback-journal file: no write-ahead log is expected next to it.
		expect([backup.bytes[18], backup.bytes[19]]).toEqual([1, 1])
	})

	test('3: text sent just before the export is in the file', async () => {
		const t = start({ ...FAST, batchMs: 250 })
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc, 9)
		for (let i = 0; i < 40; i++) {
			const u = typist.next()
			t.append(scene.id, u.seq, u.bytes)
		}
		const backup = await t.call<BackupExport>('exportBackup')
		const copy = openBunInMemory(backup.bytes)
		const [row] = await copy.all('SELECT state FROM doc_state WHERE scene_id = ?', [scene.id])
		expect(storedText({ state: row?.[0] as Uint8Array, updates: [] })).toBe(typist.text())
		expect(await copy.all('SELECT count(*) FROM doc_update')).toEqual([[0]])
		await copy.close()
	})

	test('4, 5: the copy is stamped, the live project is not, and a restore keeps the stamp', async () => {
		const t = start()
		await richProject(t)
		env.clock.now = 1_700_000_000_000
		const backup = await t.call<BackupExport>('exportBackup')
		expect(backup.exportedAt).toBe(1_700_000_000_000)
		const live = await t.call<ProjectMeta>('getMeta')
		expect(live.lastBackupAt).toBeNull()
		expect(live.changedSinceBackup).toBe(true)

		const r = start()
		const restored = await r.open({
			projectId: 'restored',
			importFrom: backup.bytes,
			importTitle: 'Restored',
		})
		expect(restored.lastBackupAt).toBe(1_700_000_000_000)
		expect(restored.changedSinceBackup).toBe(false)
		expect(restored.title).toBe('Restored')
	})

	test('6: a backup with an older schema version is migrated when restored', async () => {
		const t = start()
		await richProject(t)
		const before = await content(t.db())
		const backup = await t.call<BackupExport>('exportBackup')
		const r = start({ ...FAST, migrations: [...MIGRATIONS, addColumn] })
		await r.open({ projectId: 'restored', importFrom: backup.bytes })
		expect(await r.db().all('PRAGMA user_version')).toEqual([[2]])
		const after = await content(r.db())
		expect(after.doc_state).toEqual(before.doc_state)
		expect(after.snapshot).toEqual(before.snapshot)
		expect(after.node?.length).toBe(before.node?.length)
	})

	test('a commit that fails fails the export', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const u = new Typist(scene.id, doc, 1).next()
		t.faults.failCommits = 100
		t.append(scene.id, u.seq, u.bytes)
		const error = await rejection(t.call('exportBackup'))
		expect(['io', 'quota']).toContain(error.code)
		expect(error.message).toContain('injected failure')
		// The update stays queued: the next export carries it.
		t.faults.failCommits = 0
		const backup = await t.call<BackupExport>('exportBackup')
		const r = start()
		await r.open({ projectId: 'restored', importFrom: backup.bytes })
		const [restored] = await r.call<StoredDoc[]>('openDocs', [scene.id])
		expect(restored?.lastSeq).toBe(u.seq)
	})
})

describe('markBackedUp', () => {
	test('8: clears the flag when nothing changed since the export', async () => {
		const t = start()
		await richProject(t)
		const backup = await t.call<BackupExport>('exportBackup')
		await t.call('markBackedUp', { exportedAt: backup.exportedAt, token: backup.token })
		const meta = await t.call<ProjectMeta>('getMeta')
		expect(meta.lastBackupAt).toBe(backup.exportedAt)
		expect(meta.changedSinceBackup).toBe(false)
	})

	test('10: a change after the export keeps the flag set', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc, 2)
		const backup = await t.call<BackupExport>('exportBackup')
		const u = typist.next()
		t.append(scene.id, u.seq, u.bytes)
		await t.until((e) => e.type === 'durable' && e.seq === u.seq)
		await t.call('markBackedUp', { exportedAt: backup.exportedAt, token: backup.token })
		const meta = await t.call<ProjectMeta>('getMeta')
		expect(meta.lastBackupAt).toBe(backup.exportedAt)
		expect(meta.changedSinceBackup).toBe(true)
	})

	test('10: a change still queued when the stamp lands sets the flag again when it commits', async () => {
		const t = start({ ...FAST, batchMs: 100 })
		const { scene, doc } = await createProject(t)
		const typist = new Typist(scene.id, doc, 2)
		const backup = await t.call<BackupExport>('exportBackup')
		const u = typist.next()
		t.append(scene.id, u.seq, u.bytes)
		await t.call('markBackedUp', { exportedAt: backup.exportedAt, token: backup.token })
		await t.until((e) => e.type === 'durable' && e.seq === u.seq)
		expect((await t.call<ProjectMeta>('getMeta')).changedSinceBackup).toBe(true)
	})

	test('a token from an earlier worker never clears the flag', async () => {
		const t = start()
		await createProject(t)
		await t.call('setMeta', { title: 'Changed' })
		const backup = await t.call<BackupExport>('exportBackup')
		await t.call('close')
		const again = start()
		await again.open({ projectId: 'p1' })
		expect((await again.call<ProjectMeta>('getMeta')).changedSinceBackup).toBe(true)
		await again.call('markBackedUp', { exportedAt: backup.exportedAt, token: backup.token })
		const meta = await again.call<ProjectMeta>('getMeta')
		expect(meta.lastBackupAt).toBe(backup.exportedAt)
		expect(meta.changedSinceBackup).toBe(true)
	})

	test('an older export does not move the date back; bad arguments are refused', async () => {
		const t = start()
		await createProject(t)
		await t.call('markBackedUp', { exportedAt: 5000, token: 0 })
		await t.call('markBackedUp', { exportedAt: 4000, token: 0 })
		expect((await t.call<ProjectMeta>('getMeta')).lastBackupAt).toBe(5000)
		expect((await rejection(t.call('markBackedUp', { exportedAt: 'x', token: 1 }))).code).toBe(
			'invalid',
		)
		expect((await rejection(t.call('markBackedUp'))).code).toBe('invalid')
	})
})

describe('stats and check', () => {
	test('12: bytes are the database size, close to the file on disk', async () => {
		const t = start()
		await richProject(t)
		await t.db().all('PRAGMA wal_checkpoint(TRUNCATE)')
		const stats = await t.call<{
			bytes: number
			freeBytes: number
			schemaVersion: number
			sqliteVersion: string
		}>('stats')
		const real = statSync(env.dbFile('p1')).size
		expect(Math.abs(stats.bytes - real) / real).toBeLessThan(0.05)
		expect(stats.freeBytes).toBeGreaterThanOrEqual(0)
		expect(stats.schemaVersion).toBe(latestVersion(MIGRATIONS))
		expect(stats.sqliteVersion).toMatch(/^\d+\.\d+\.\d+/)
	})

	test('13: a healthy project has no problems', async () => {
		const t = start()
		await richProject(t)
		expect(await t.call('check')).toEqual({ ok: true, detail: 'ok' })
	})
})

describe('projectFile', () => {
	const read = (file: string) => new Uint8Array(readFileSync(file))

	test('a closed project: the file as stored, without opening it', async () => {
		const t = start()
		await createProject(t)
		await t.call('close')
		const before = read(env.dbFile('p1'))
		const r = start()
		const bytes = await r.call<Uint8Array>('projectFile', 'p1')
		expect(bytes).toEqual(before)
		expect(read(env.dbFile('p1'))).toEqual(before)
		expect(locks.isHeld('fjader:project:p1')).toBe(false)
		// The worker opens nothing afterwards.
		expect((await rejection(r.open({ projectId: 'p1' }))).code).toBe('invalid')
	})

	test('a newer schema is read as it is', async () => {
		const t = start()
		await createProject(t)
		await t.db().exec('PRAGMA user_version = 99')
		await t.call('close')
		const before = read(env.dbFile('p1'))
		expect((await rejection(start().open({ projectId: 'p1' }))).code).toBe('newer-schema')
		expect(await start().call<Uint8Array>('projectFile', 'p1')).toEqual(before)
	})

	test('commits that are only in the write-ahead log are included', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		await t.db().exec('PRAGMA wal_autocheckpoint=0')
		await t.db().all('PRAGMA wal_checkpoint(TRUNCATE)')
		const typist = new Typist(scene.id, doc, 5)
		for (let i = 0; i < 30; i++) {
			const u = typist.next()
			t.append(scene.id, u.seq, u.bytes)
		}
		await t.until((e) => e.type === 'durable' && e.seq === 30)
		// A kill: the worker is gone without closing; another worker (with its own locks) reads.
		const other = start(FAST, nodeEnv(root, new LockTable()))
		const bytes = await other.call<Uint8Array>('projectFile', 'p1')
		expect(bytes.byteLength).toBeGreaterThan(0)
		const copy = openBunInMemory(bytes)
		expect(
			await copy.all('SELECT count(*) FROM doc_update WHERE scene_id = ?', [scene.id]),
		).toEqual([[30]])
		await copy.close()
		// Through the worker that has it open, too.
		expect(await t.call<Uint8Array>('projectFile', 'p1')).toEqual(bytes)
	})

	test('a missing project is not-found, a bad id invalid', async () => {
		expect((await rejection(start().call('projectFile', 'nothing'))).code).toBe('not-found')
		expect((await rejection(start().call('projectFile', '../x'))).code).toBe('invalid')
		const t = start()
		await createProject(t)
		expect((await rejection(t.call('projectFile', 'other'))).code).toBe('invalid')
	})
})

describe('checkProject', () => {
	const read = (file: string) => new Uint8Array(readFileSync(file))

	test('13: a healthy closed project checks ok, and nothing of it is opened or written', async () => {
		const t = start()
		await createProject(t)
		await t.call('close')
		const before = read(env.dbFile('p1'))
		const files = () => readdirSync(path.dirname(env.dbFile('p1'))).sort()
		const names = files()
		expect(await start().call('checkProject', 'p1')).toEqual({ ok: true, detail: 'ok' })
		expect(read(env.dbFile('p1'))).toEqual(before)
		expect(files()).toEqual(names)
		expect(locks.isHeld('fjader:project:p1')).toBe(false)
	})

	test('a project of an older schema is checked, not migrated', async () => {
		const t = start()
		await createProject(t)
		await t.call('close')
		const before = read(env.dbFile('p1'))
		const newer = start({ ...FAST, migrations: [...MIGRATIONS, addColumn] })
		expect(await newer.call('checkProject', 'p1')).toEqual({ ok: true, detail: 'ok' })
		expect(read(env.dbFile('p1'))).toEqual(before)
	})

	test('a damaged file is reported, not thrown', async () => {
		const t = start()
		await createProject(t)
		await t.call('close')
		const bytes = read(env.dbFile('p1'))
		// A b-tree page full of noise: the header still says SQLite.
		const pageSize = (bytes[16] ?? 0) * 256 + (bytes[17] ?? 0)
		bytes.fill(0xa5, pageSize * 2, pageSize * 3)
		writeFileSync(env.dbFile('p1'), bytes)
		const result = await start().call<{ ok: boolean; detail: string }>('checkProject', 'p1')
		expect(result.ok).toBe(false)
		expect(result.detail).not.toBe('')
	})
})
