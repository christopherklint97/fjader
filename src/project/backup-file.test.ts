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

/** A SQLite varint. */
function varint(value: number): number[] {
	const groups: number[] = []
	do {
		groups.unshift(value % 128)
		value = Math.floor(value / 128)
	} while (value > 0)
	return groups.map((g, i) => (i < groups.length - 1 ? g | 0x80 : g))
}

/** Page 1's layout: its cell count, its first pointer's place, and where its free space starts. */
function firstPage(bytes: Uint8Array) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	expect(bytes[100]).toBe(13) // a leaf table page
	const cells = view.getUint16(103)
	return { view, cells, pointers: 108, free: 108 + 2 * cells + 16 }
}

/** Points page 1's first cell at a crafted leaf-table cell written in its free space. */
function craftCell(bytes: Uint8Array, cell: number[]): Uint8Array {
	const copy = bytes.slice()
	const { view, pointers, free } = firstPage(copy)
	copy.set(cell, free)
	view.setUint16(pointers, free)
	return copy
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

	describe('crafted files fail fast', () => {
		test('a cell claiming a payload larger than the file', () => {
			const bytes = project()
			const crafted = craftCell(bytes, [...varint(200_000_000), 1, 2, 0, 0, 0, 2])
			expect(() => readBackupInfo(crafted, 1)).toThrow('the cells are larger than the file')
		})

		test('repeated cell pointers', () => {
			const bytes = project().slice()
			const { view, pointers, cells } = firstPage(bytes)
			expect(cells).toBeGreaterThan(1)
			view.setUint16(pointers + 2, view.getUint16(pointers))
			expect(() => readBackupInfo(bytes, 1)).toThrow('page 1 has a damaged cell pointer')
		})

		test('more cell pointers than fit in the page', () => {
			const bytes = project().slice()
			firstPage(bytes).view.setUint16(103, 0xffff)
			expect(() => readBackupInfo(bytes, 1)).toThrow('page 1 lists more cells than fit')
		})

		test('an overflow chain that loops', () => {
			const bytes = project({ rows: 2000 }).slice()
			const view = new DataView(bytes.buffer)
			const usable = view.getUint16(16)
			const last = bytes.length / usable
			// The last page's next-page pointer names itself.
			view.setUint32((last - 1) * usable, last)
			// A payload whose local part is the minimum, followed by the first overflow page.
			const local = Math.floor(((usable - 12) * 32) / 255) - 23
			const size = local + 3 * (usable - 4)
			const head = [last >>> 24, (last >>> 16) & 0xff, (last >>> 8) & 0xff, last & 0xff]
			const cell = [...varint(size), 1, ...new Array(local).fill(0), ...head]
			expect(() => readBackupInfo(craftCell(bytes, cell), 1)).toThrow(`page ${last} is used twice`)
		})

		test('a usable page size below 480', () => {
			const bytes = project({ pageSize: 512 }).slice()
			bytes[20] = 64
			expect(() => readBackupInfo(bytes, 1)).toThrow('the database header is damaged')
		})
	})
})
