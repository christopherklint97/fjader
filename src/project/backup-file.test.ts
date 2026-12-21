import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { random } from '../model/test-docs'
import { BackupFileError, readBackupInfo } from './backup-file'

function database(setup: (db: Database) => void): Uint8Array {
	const db = new Database(':memory:')
	setup(db)
	const bytes = new Uint8Array(db.serialize())
	db.close()
	return bytes
}

function project(
	options: { title?: string; version?: number; rows?: number; pageSize?: number } = {},
): Uint8Array {
	return database((db) => {
		if (options.pageSize) db.run(`PRAGMA page_size = ${options.pageSize}`)
		db.run(`PRAGMA user_version = ${options.version ?? 1}`)
		db.run('CREATE TABLE node (id TEXT PRIMARY KEY, title TEXT) WITHOUT ROWID')
		db.run('CREATE TABLE meta (key TEXT PRIMARY KEY, value) WITHOUT ROWID')
		const insert = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
		insert.run('format', 'fjader-project')
		insert.run('title', options.title ?? 'Min roman')
		insert.run('created_at', 1_700_000_000_000)
		insert.run('changed_since_backup', 0)
		insert.run('last_backup_at', null)
		insert.run('manuscript', JSON.stringify({ byline: 'x'.repeat(9000) }))
		for (let i = 0; i < (options.rows ?? 0); i++) insert.run(`extra_${i}`, `value ${i}`)
	})
}

function problem(bytes: Uint8Array): string {
	try {
		readBackupInfo(bytes, 1)
		return 'ok'
	} catch (error) {
		return error instanceof BackupFileError ? error.problem : `other: ${String(error)}`
	}
}

describe('readBackupInfo', () => {
	test('reads the title and version of a project database', () => {
		expect(readBackupInfo(project(), 1)).toEqual({ title: 'Min roman', schemaVersion: 1 })
	})

	test('reads through interior pages and overflow pages, at several page sizes', () => {
		for (const pageSize of [512, 1024, 4096, 65536]) {
			const title = `Long ${'ä'.repeat(3000)} title`
			expect(readBackupInfo(project({ title, rows: 2000, pageSize }), 1).title).toBe(title)
		}
	})

	test('refuses a schema version above the known one as newer', () => {
		expect(problem(project({ version: 2 }))).toBe('newer')
	})

	test('refuses what is not a Fjäder project', () => {
		const text = new TextEncoder().encode('Chapter one\n\nIt was a dark night.\n'.repeat(200))
		const rnd = random(3)
		const noise = new Uint8Array(1 << 20).map(() => Math.floor(rnd() * 256))
		const other = database((db) => {
			db.run('CREATE TABLE meta (key TEXT PRIMARY KEY, value)')
			db.run("INSERT INTO meta VALUES ('format', 'something-else')")
		})
		const unrelated = database((db) => {
			db.run('CREATE TABLE photos (id INTEGER PRIMARY KEY, name TEXT)')
		})
		const whole = project({ rows: 2000 })
		const truncated = whole.subarray(0, Math.floor(whole.length / 2) + 100)
		for (const bytes of [text, noise, other, unrelated, truncated, new Uint8Array(0)]) {
			expect(problem(bytes)).toBe('not-backup')
		}
	})

	test('a rowid meta table is read as well', () => {
		const bytes = database((db) => {
			db.run('CREATE TABLE meta (key TEXT PRIMARY KEY, value)')
			db.run("INSERT INTO meta VALUES ('format', 'fjader-project'), ('title', 'Rowid')")
		})
		expect(readBackupInfo(bytes, 1).title).toBe('Rowid')
	})
})
