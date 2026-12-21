// Opening, importing, migrating, locking and closing projects (docs/specs/03-storage-worker.md,
// criteria 9 to 11, 13, 16, 17 and 19 on the Node side), over Bun's SQLite.
import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { NodeRow, ProjectInfo } from '../../model/types'
import type { StorageError, StoredDoc } from '../protocol'
import { openBunInMemory } from './bun-db'
import type { Db } from './db'
import { PRE_MIGRATION_FILE } from './handlers/lifecycle'
import { MIGRATIONS, type Migration } from './migrate'
import { OBJECTS_1 } from './migrations/001'
import { LockTable, type NodeEnv, nodeEnv } from './testing/node-env'
import { createProject, FAST, startWorker, type TestWorker } from './testing/run'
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

async function rejection(promise: Promise<unknown>): Promise<StorageError> {
	try {
		await promise
	} catch (error) {
		return error as StorageError
	}
	throw new Error('expected a rejection')
}

function sha(file: string): string {
	return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/** A closed project with one scene holding some text. */
async function projectWithText(projectId = 'p1'): Promise<{ scene: NodeRow; text: string }> {
	const t = start()
	const { scene, doc } = await createProject(t, projectId)
	const typist = new Typist(scene.id, doc)
	for (let i = 0; i < 30; i++) {
		const u = typist.next()
		t.append(scene.id, u.seq, u.bytes)
	}
	await t.call('close')
	return { scene, text: typist.text() }
}

function readInfoJson(projectId: string): ProjectInfo {
	return JSON.parse(readFileSync(path.join(root, 'projects', projectId, 'info.json'), 'utf8'))
}

describe('open', () => {
	test('create makes meta, one empty scene and info.json; open rejects a missing project', async () => {
		const t = start()
		const meta = await t.open({ projectId: 'p1', create: { title: 'Roman', lang: 'sv' } })
		expect(meta).toMatchObject({
			projectId: 'p1',
			title: 'Roman',
			lang: 'sv',
			profile: 'prose',
			changedSinceBackup: false,
			lastBackupAt: null,
		})
		const tree = await t.call<NodeRow[]>('loadTree')
		expect(tree.map((n) => [n.kind, n.parentId, n.words])).toEqual([['scene', null, 0]])
		const [doc] = await t.call<StoredDoc[]>('openDocs', [tree[0]?.id])
		expect(storedText(doc as StoredDoc)).toBe('')
		expect(readInfoJson('p1')).toMatchObject({
			id: 'p1',
			title: 'Roman',
			words: 0,
			schemaVersion: 1,
		})

		const other = start()
		expect((await rejection(other.open({ projectId: 'missing' }))).code).toBe('not-found')
		expect(existsSync(path.join(root, 'projects', 'missing'))).toBe(false)
	})

	test('a create that stops part way leaves no half-made project', async () => {
		// The worker dies while creating: nothing cleans up after it.
		const removeProject = env.removeProject
		env.removeProject = async () => {}
		env.wrap = (db) => ({
			...db,
			async run(sql, params) {
				if (sql.startsWith('INSERT INTO node')) throw new Error('killed')
				return db.run(sql, params)
			},
		})
		const t = start()
		await rejection(createProject(t))
		env.removeProject = removeProject
		env.wrap = null
		const raw = new Database(env.dbFile('p1'))
		expect(raw.query('PRAGMA user_version').values()).toEqual([[0]])
		expect(raw.query('SELECT count(*) FROM sqlite_master').values()).toEqual([[0]])
		raw.close()
		// Opening it finds no project and removes what is left.
		const again = start()
		expect((await rejection(again.open({ projectId: 'p1' }))).code).toBe('not-found')
		expect(existsSync(path.join(root, 'projects', 'p1'))).toBe(false)
	})

	test('quick_check runs once per session when idle; a failure is reported as corrupt', async () => {
		const checks: string[] = []
		const t = start({ ...FAST, checkAfterMs: 10 })
		t.faults.failStatement = (sql) => {
			if (sql !== 'PRAGMA quick_check') return false
			checks.push(sql)
			return checks.length > 1
		}
		await createProject(t)
		await Bun.sleep(60)
		await t.idle()
		expect(checks.length).toBe(1)
		expect(t.events.some((e) => e.type === 'write-error')).toBe(false)
		await t.call('close')

		const again = start({ ...FAST, checkAfterMs: 10 })
		again.faults.failStatement = t.faults.failStatement
		await again.open({ projectId: 'p1' })
		const error = await again.until((e) => e.type === 'write-error')
		expect(error).toMatchObject({ error: { code: 'corrupt' }, attempts: 1 })
		expect(checks.length).toBe(2)
	})

	test('create rejects an existing project', async () => {
		await projectWithText()
		const t = start()
		const error = await rejection(t.open({ projectId: 'p1', create: { title: 'x', lang: 'en' } }))
		expect(error.code).toBe('invalid')
		const again = start()
		await again.open({ projectId: 'p1' })
	})

	test('16: pragmas of an open project', async () => {
		const t = start()
		await createProject(t)
		const pragma = async (name: string) => (await t.db().all(`PRAGMA ${name}`))[0]?.[0]
		expect(await pragma('journal_mode')).toBe('wal')
		expect(await pragma('synchronous')).toBe(1)
		expect(await pragma('locking_mode')).toBe('exclusive')
		expect(await pragma('foreign_keys')).toBe(1)
		expect(await pragma('user_version')).toBe(1)
	})

	test('17: every stub handler rejects with not-implemented', async () => {
		const t = start()
		const { scene } = await createProject(t)
		const stubs: [string, unknown[]][] = [
			['search', [{ text: 'x' }, 10]],
			['searchScene', [{ text: 'x' }, scene.id]],
			['allText', []],
			['createSnapshot', [scene.id, 'manual']],
			['listSnapshots', [scene.id]],
			['getSnapshot', ['s']],
			['renameSnapshot', ['s', 'n']],
			['deleteSnapshot', ['s']],
			['listBookmarks', []],
			['putBookmark', [{}]],
			['deleteBookmark', ['b']],
			['wordsToday', []],
			['exportBackup', []],
			['markBackedUp', [1, 0]],
			['stats', []],
			['check', []],
		]
		for (const [method, args] of stubs) {
			const error = await rejection(t.call(method, ...args))
			expect([method, error.code]).toEqual([method, 'not-implemented'])
		}
	})

	test('a second open in one worker and unknown methods are invalid', async () => {
		const t = start()
		await createProject(t)
		expect(
			(await rejection(t.open({ projectId: 'p2', create: { title: 'x', lang: 'en' } }))).code,
		).toBe('invalid')
		expect((await rejection(t.call('nonsense'))).code).toBe('invalid')
	})
})

describe('locks (9)', () => {
	test('a second opener waits for the lock and opens when the first closes', async () => {
		await projectWithText()
		const first = start()
		await first.open({ projectId: 'p1' })
		const second = start()
		let opened = false
		const opening = second.open({ projectId: 'p1' }).then(() => {
			opened = true
		})
		await second.until((e) => e.type === 'lock-waiting')
		await Bun.sleep(20)
		expect(opened).toBe(false)
		await first.call('close')
		await opening
		expect(opened).toBe(true)
		expect(first.events.some((e) => e.type === 'lock-waiting')).toBe(false)
	})

	test('two projects open at once', async () => {
		const a = start()
		const b = start()
		await Promise.all([createProject(a, 'pa'), createProject(b, 'pb')])
		expect(a.events.concat(b.events).some((e) => e.type === 'lock-waiting')).toBe(false)
	})

	test('a failed open releases the lock', async () => {
		const t = start()
		await rejection(t.open({ projectId: 'p1' }))
		expect(locks.isHeld('fjader:project:p1')).toBe(false)
	})
})

describe('schema versions', () => {
	test('10: a newer schema is rejected and the file is not modified', async () => {
		await projectWithText()
		const file = env.dbFile('p1')
		const raw = new Database(file)
		raw.run('PRAGMA user_version = 99')
		raw.run('PRAGMA wal_checkpoint(TRUNCATE)')
		raw.close()
		const before = sha(file)
		const names = () => readdirSync(path.dirname(file)).sort()
		const files = names()

		const t = start()
		expect((await rejection(t.open({ projectId: 'p1' }))).code).toBe('newer-schema')
		expect(sha(file)).toBe(before)
		expect(names()).toEqual(files)
		expect(locks.isHeld('fjader:project:p1')).toBe(false)
	})

	const addColumn: Migration = {
		version: 2,
		objects: [...OBJECTS_1],
		up: (db: Db) => db.exec("ALTER TABLE node ADD COLUMN colour TEXT NOT NULL DEFAULT ''"),
	}
	const addTable: Migration = {
		version: 3,
		objects: [...OBJECTS_1, 'extra'],
		up: (db: Db) => db.exec('CREATE TABLE extra (id INTEGER PRIMARY KEY)'),
	}
	const failing: Migration = {
		version: 3,
		objects: [],
		up: async () => {
			throw new Error('migration 3 broke')
		},
	}

	function columns(file: string): string[] {
		const raw = new Database(file, { readonly: true })
		try {
			return raw
				.query('PRAGMA table_info(node)')
				.all()
				.map((c) => (c as { name: string }).name)
		} finally {
			raw.close()
		}
	}

	test('11: pending migrations run together after a pre-migration copy', async () => {
		const { scene, text } = await projectWithText()
		const t = start({ ...FAST, migrations: [...MIGRATIONS, addColumn, addTable] })
		await t.open({ projectId: 'p1' })
		expect((await t.db().all('PRAGMA user_version'))[0]?.[0]).toBe(3)
		const copy = readFileSync(path.join(root, 'projects', 'p1', PRE_MIGRATION_FILE))
		const old = openBunInMemory(new Uint8Array(copy))
		expect(await old.all('PRAGMA user_version')).toEqual([[1]])
		expect(await old.all('SELECT count(*) FROM node')).toEqual([[1]])
		await old.close()
		const [doc] = await t.call<StoredDoc[]>('openDocs', [scene.id])
		expect(storedText(doc as StoredDoc)).toBe(text)
		await t.call('close')
		expect(columns(env.dbFile('p1'))).toContain('colour')
	})

	test('11: a failing migration rolls back every pending one', async () => {
		const { scene, text } = await projectWithText()
		const t = start({ ...FAST, migrations: [...MIGRATIONS, addColumn, failing] })
		expect((await rejection(t.open({ projectId: 'p1' }))).code).toBe('migration-failed')
		expect(columns(env.dbFile('p1'))).not.toContain('colour')
		const raw = new Database(env.dbFile('p1'), { readonly: true })
		expect(raw.query('PRAGMA user_version').values()).toEqual([[1]])
		raw.close()
		expect(locks.isHeld('fjader:project:p1')).toBe(false)

		const v1 = start()
		await v1.open({ projectId: 'p1' })
		const [doc] = await v1.call<StoredDoc[]>('openDocs', [scene.id])
		expect(storedText(doc as StoredDoc)).toBe(text)
	})
})

describe('importFrom (13)', () => {
	test('random bytes are corrupt and leave nothing behind', async () => {
		const t = start()
		const error = await rejection(t.open({ projectId: 'imp', importFrom: randomBytes(1 << 20) }))
		expect(error.code).toBe('corrupt')
		expect(existsSync(path.join(root, 'projects', 'imp'))).toBe(false)
		expect(locks.isHeld('fjader:project:imp')).toBe(false)
	})

	test('a SQLite header followed by garbage is corrupt', async () => {
		const bytes = new Uint8Array(randomBytes(64 * 1024))
		bytes.set(new TextEncoder().encode('SQLite format 3\0'))
		const t = start()
		expect((await rejection(t.open({ projectId: 'imp', importFrom: bytes }))).code).toBe('corrupt')
		expect(existsSync(path.join(root, 'projects', 'imp'))).toBe(false)
	})

	test('a SQLite database that is not a project is corrupt', async () => {
		const other = new Database(':memory:')
		other.run('CREATE TABLE t (x)')
		const bytes = new Uint8Array(other.serialize())
		other.close()
		const t = start()
		expect((await rejection(t.open({ projectId: 'imp', importFrom: bytes }))).code).toBe('corrupt')
		expect(existsSync(path.join(root, 'projects', 'imp'))).toBe(false)
	})

	test('a newer backup is rejected and leaves nothing behind', async () => {
		await projectWithText()
		const raw = new Database(env.dbFile('p1'))
		raw.run('PRAGMA user_version = 99')
		const bytes = new Uint8Array(raw.serialize())
		raw.close()
		const t = start()
		expect((await rejection(t.open({ projectId: 'imp', importFrom: bytes }))).code).toBe(
			'newer-schema',
		)
		expect(existsSync(path.join(root, 'projects', 'imp'))).toBe(false)
	})

	test('a backup with a trigger, a view, an extra or a missing table, or no version is corrupt', async () => {
		await projectWithText()
		const tamper = [
			'CREATE TRIGGER t AFTER INSERT ON node BEGIN DELETE FROM node; END',
			'CREATE VIEW v AS SELECT 1',
			'CREATE TABLE extra (x)',
			'DROP TABLE bookmark',
			'PRAGMA user_version = 0',
		]
		const raw = new Database(env.dbFile('p1'))
		raw.run('PRAGMA journal_mode=delete') // a file in memory cannot be in WAL mode
		const intact = raw.serialize()
		raw.close()
		for (const sql of tamper) {
			const copy = Database.deserialize(intact)
			copy.run(sql)
			const bytes = new Uint8Array(copy.serialize())
			copy.close()
			const t = start()
			const error = await rejection(t.open({ projectId: 'imp', importFrom: bytes }))
			expect([sql, error.code]).toEqual([sql, 'corrupt'])
			expect(existsSync(path.join(root, 'projects', 'imp'))).toBe(false)
		}
	})

	test('a backup imports under a new id and title and keeps its backup flags', async () => {
		const { scene, text } = await projectWithText()
		const raw = new Database(env.dbFile('p1'))
		raw.run("UPDATE meta SET value = 1234 WHERE key = 'last_backup_at'")
		raw.run("UPDATE meta SET value = 0 WHERE key = 'changed_since_backup'")
		const bytes = new Uint8Array(raw.serialize())
		raw.close()
		const t = start()
		const meta = await t.open({ projectId: 'copy', importFrom: bytes, importTitle: 'Restored' })
		expect(meta).toMatchObject({
			projectId: 'copy',
			title: 'Restored',
			lastBackupAt: 1234,
			changedSinceBackup: false,
		})
		const [doc] = await t.call<StoredDoc[]>('openDocs', [scene.id])
		expect(storedText(doc as StoredDoc)).toBe(text)
		expect(readInfoJson('copy')).toMatchObject({ id: 'copy', title: 'Restored' })
	})
})

describe('info.json (19)', () => {
	function size(file: string): number {
		const raw = new Database(file, { readonly: true })
		try {
			const [[count]] = raw.query('PRAGMA page_count').values() as [[number]]
			const [[page]] = raw.query('PRAGMA page_size').values() as [[number]]
			return count * page
		} finally {
			raw.close()
		}
	}

	test('bytes match page count times page size after open, flush and close', async () => {
		const t = start()
		const { scene, doc } = await createProject(t)
		const check = async () => {
			const [[count]] = (await t.db().all('PRAGMA page_count')) as [[number]]
			const [[page]] = (await t.db().all('PRAGMA page_size')) as [[number]]
			expect(Math.abs(readInfoJson('p1').bytes - count * page)).toBeLessThanOrEqual(
				count * page * 0.05,
			)
		}
		await check()
		const typist = new Typist(scene.id, doc)
		for (let i = 0; i < 300; i++) {
			const u = typist.type(`${'word '.repeat(40)}\n`)
			t.append(scene.id, u.seq, u.bytes)
		}
		await t.call('flush')
		await check()
		await t.call('close')
		const bytes = size(env.dbFile('p1'))
		expect(Math.abs(readInfoJson('p1').bytes - bytes)).toBeLessThanOrEqual(bytes * 0.05)
		expect(readInfoJson('p1').words).toBe(12_000)
	})
})
