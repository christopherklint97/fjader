// The Db interface over Bun's SQLite, for unit tests and the fixture generator (architecture.md
// section 6.2). Never imported by the app.
import { Database } from 'bun:sqlite'
import { type Db, type RawDb, type SqlValue, toDb } from './db'

function raw(db: Database): RawDb {
	return {
		exec(sql) {
			db.run(sql)
		},
		run(sql, params) {
			db.query(sql).run(...((params ?? []) as never[]))
		},
		all(sql, params) {
			return db.query(sql).values(...((params ?? []) as never[])) as SqlValue[][]
		},
		inTransaction() {
			return db.inTransaction
		},
		exportFile() {
			return new Uint8Array(db.serialize())
		},
		close() {
			db.close(false)
		},
	}
}

/** A database file, created when missing. */
export function openBunDatabase(file: string): Db {
	return toDb(raw(new Database(file, { create: true, strict: false })))
}

/** A database held only in memory, from a file's bytes. */
export function openBunInMemory(bytes: Uint8Array): Db {
	const copy = new Uint8Array(bytes)
	// A file written in WAL mode says so in bytes 18 and 19; in memory it must be a rollback file.
	if (copy.byteLength > 19) {
		copy[18] = 1
		copy[19] = 1
	}
	return toDb(raw(Database.deserialize(copy)))
}
