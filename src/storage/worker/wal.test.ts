import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { applyWal, committedFrames } from './wal'

let dir: string
beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), 'fjader-wal-'))
})
afterEach(() => {
	rmSync(dir, { recursive: true, force: true })
})

/** A database in WAL mode that never checkpoints by itself, so that commits stay in the log. */
function walDatabase(): { db: Database; file: string } {
	const file = path.join(dir, 'a.db')
	const db = new Database(file, { create: true })
	db.run('PRAGMA journal_mode=wal')
	db.run('PRAGMA wal_autocheckpoint=0')
	db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)')
	return { db, file }
}

function insert(db: Database, from: number, count: number): void {
	const statement = db.prepare('INSERT INTO t (id, body) VALUES (?, ?)')
	db.transaction(() => {
		for (let i = from; i < from + count; i++) statement.run(i, `row ${i} ${'x'.repeat(200)}`)
	})()
}

function rows(bytes: Uint8Array): { count: number; ok: unknown } {
	const file = path.join(dir, `read-${Math.random()}.db`)
	writeFileSync(file, bytes)
	const db = new Database(file, { readonly: true })
	try {
		const count = (db.query('SELECT count(*) AS n FROM t').get() as { n: number }).n
		const ok = (db.query('PRAGMA integrity_check').get() as Record<string, unknown>).integrity_check
		return { count, ok }
	} finally {
		db.close()
	}
}

const read = (file: string) => new Uint8Array(readFileSync(file))

describe('applyWal', () => {
	test('commits that are only in the log are in the result', () => {
		const { db, file } = walDatabase()
		db.run('PRAGMA wal_checkpoint(TRUNCATE)')
		insert(db, 0, 500)
		const main = read(file)
		const wal = read(`${file}-wal`)
		expect(wal.byteLength).toBeGreaterThan(0)
		expect(rows(main).count).toBe(0)
		const merged = applyWal(main, wal)
		expect(rows(merged)).toEqual({ count: 500, ok: 'ok' })
		db.close()
	})

	test('a frame cut short by a kill, and frames after the last commit, are left out', () => {
		const { db, file } = walDatabase()
		db.run('PRAGMA wal_checkpoint(TRUNCATE)')
		insert(db, 0, 100)
		const firstCommit = read(`${file}-wal`).byteLength
		insert(db, 100, 100)
		const main = read(file)
		const wal = read(`${file}-wal`)
		// Cut in the middle of the second transaction's last frame.
		expect(rows(applyWal(main, wal.subarray(0, wal.byteLength - 100))).count).toBe(100)
		// The second transaction's frames without its commit frame.
		const pageSize = committedFrames(wal)?.pageSize as number
		const withoutCommit = wal.subarray(0, wal.byteLength - (pageSize + 24))
		expect(withoutCommit.byteLength).toBeGreaterThan(firstCommit)
		expect(rows(applyWal(main, withoutCommit)).count).toBe(100)
		expect(rows(applyWal(main, wal)).count).toBe(200)
		db.close()
	})

	test('a damaged frame ends the log there', () => {
		const { db, file } = walDatabase()
		db.run('PRAGMA wal_checkpoint(TRUNCATE)')
		insert(db, 0, 100)
		const firstCommit = read(`${file}-wal`).byteLength
		insert(db, 100, 100)
		const wal = read(`${file}-wal`)
		wal[firstCommit + 24 + 10] = (wal[firstCommit + 24 + 10] as number) ^ 0xff
		expect(rows(applyWal(read(file), wal)).count).toBe(100)
		db.close()
	})

	test('frames of an earlier generation of the log are ignored', () => {
		const { db, file } = walDatabase()
		insert(db, 0, 300)
		// A full checkpoint; the next write starts the log again from its start with new salts,
		// leaving the old frames after it.
		db.run('PRAGMA wal_checkpoint(PASSIVE)')
		const before = read(`${file}-wal`).byteLength
		db.run('DELETE FROM t WHERE id >= 10')
		const wal = read(`${file}-wal`)
		expect(wal.byteLength).toBe(before)
		expect(rows(applyWal(read(file), wal)).count).toBe(10)
		db.close()
	})

	test('no log, an empty log or a log with no commit leaves the main file as it is', () => {
		const { db, file } = walDatabase()
		insert(db, 0, 10)
		db.run('PRAGMA wal_checkpoint(TRUNCATE)')
		const main = read(file)
		expect(applyWal(main, null)).toBe(main)
		expect(applyWal(main, new Uint8Array(0))).toBe(main)
		expect(applyWal(main, new Uint8Array(32))).toBe(main)
		db.close()
	})

	test('a commit claiming a size beyond every page it has is held to the pages there are', () => {
		const { db, file } = walDatabase()
		db.run('PRAGMA wal_checkpoint(TRUNCATE)')
		insert(db, 0, 50)
		const main = read(file)
		const wal = new Uint8Array(read(`${file}-wal`))
		const view = new DataView(wal.buffer)
		const pageSize = view.getUint32(8)
		const frame = 24 + pageSize
		const frames = (wal.byteLength - 32) / frame
		// The last frame commits; it now claims a database of 2^31 pages. Every frame's checksum
		// is written again, as SQLite would have (native byte order, little-endian magic).
		const big = view.getUint32(0) === 0x377f0683
		view.setUint32(32 + (frames - 1) * frame + 4, 0x7fffffff)
		let s0 = view.getUint32(24)
		let s1 = view.getUint32(28)
		const sum = (at: number, length: number) => {
			for (let i = at; i < at + length; i += 8) {
				s0 = (s0 + view.getUint32(i, !big) + s1) >>> 0
				s1 = (s1 + view.getUint32(i + 4, !big) + s0) >>> 0
			}
		}
		for (let f = 0; f < frames; f++) {
			const at = 32 + f * frame
			sum(at, 8)
			sum(at + 24, pageSize)
			view.setUint32(at + 16, s0)
			view.setUint32(at + 20, s1)
		}
		expect(committedFrames(wal)?.dbPages).toBe(0x7fffffff)
		const merged = applyWal(main, wal)
		expect(merged.byteLength).toBeLessThanOrEqual(Math.max(main.byteLength, frames * pageSize))
		expect(rows(merged)).toEqual({ count: 50, ok: 'ok' })
		db.close()
	})
})
