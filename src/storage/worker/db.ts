// The database interface the storage worker uses (architecture.md section 6.2). sqlite.ts
// implements it over the official SQLite WASM build in the browser, bun-db.ts over Bun's SQLite
// for unit tests and the fixture generator. Nothing in this file imports a SQLite package.

export type SqlValue = string | number | bigint | null | Uint8Array

export interface Db {
	exec(sql: string): Promise<void>
	run(sql: string, params?: SqlValue[]): Promise<void>
	all(sql: string, params?: SqlValue[]): Promise<SqlValue[][]>
	/** Runs fn in a transaction. Called inside another transaction it uses a savepoint, so a
	 * failure rolls back only fn's part and the outer transaction can still commit. */
	transaction<T>(fn: () => Promise<T>): Promise<T>
	exportFile(): Promise<Uint8Array>
	close(): Promise<void>
}

/** The synchronous primitives an implementation provides; `toDb` adds the transactions. */
export interface RawDb {
	exec(sql: string): void
	run(sql: string, params?: SqlValue[]): void
	all(sql: string, params?: SqlValue[]): SqlValue[][]
	/** False in autocommit mode: no transaction is open. */
	inTransaction(): boolean
	exportFile(): Uint8Array
	close(): void
}

/** Thrown out of a nested transaction when SQLite has rolled back the whole outer transaction
 * (as SQLITE_FULL, SQLITE_IOERR or SQLITE_NOMEM can): nothing inside the outer transaction may
 * continue. `cause` is the original error. */
export class TransactionLost extends Error {
	constructor(override readonly cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause))
		this.name = 'TransactionLost'
	}
}

/** A Db over synchronous primitives. Transactions nest through savepoints; the worker runs one
 * database operation at a time, so one depth counter per connection is enough. */
export function toDb(raw: RawDb): Db {
	let depth = 0
	return {
		async exec(sql) {
			raw.exec(sql)
		},
		async run(sql, params) {
			raw.run(sql, params)
		},
		async all(sql, params) {
			return raw.all(sql, params)
		},
		async transaction(fn) {
			const level = depth
			const savepoint = level > 0 ? `sp${level}` : null
			const rollback = () => {
				try {
					raw.exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK')
				} catch {
					// SQLite already rolled it back (a failed COMMIT can do that).
				}
			}
			raw.exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE')
			depth = level + 1
			const fail = (error: unknown): never => {
				depth = level
				if (savepoint && !raw.inTransaction()) {
					// The outer transaction is gone with the savepoint: statements after this one
					// would each commit on their own.
					throw error instanceof TransactionLost ? error : new TransactionLost(error)
				}
				rollback()
				throw error instanceof TransactionLost && !savepoint ? error.cause : error
			}
			let result: Awaited<ReturnType<typeof fn>>
			try {
				result = await fn()
			} catch (error) {
				return fail(error)
			}
			depth = level
			try {
				raw.exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT')
			} catch (error) {
				return fail(error)
			}
			return result
		},
		async exportFile() {
			return raw.exportFile()
		},
		async close() {
			raw.close()
		},
	}
}

/** Pragmas set on every open (architecture.md section 6.2). `foreign_keys` is also switched
 * by the migration runner. The first two come first: lifecycle.ts sets them before the
 * first read. */
export const PRAGMAS = [
	'PRAGMA locking_mode=exclusive',
	// Functions named in the schema of an imported file never run with extra trust.
	'PRAGMA trusted_schema=off',
	'PRAGMA journal_mode=wal',
	'PRAGMA synchronous=normal',
	'PRAGMA wal_autocheckpoint=128',
	'PRAGMA journal_size_limit=1048576',
	'PRAGMA foreign_keys=on',
]

export async function applyPragmas(db: Db): Promise<void> {
	for (const pragma of PRAGMAS) await db.all(pragma)
}

/** The first column of the first row, or null. */
export async function scalar(db: Db, sql: string, params?: SqlValue[]): Promise<SqlValue> {
	const rows = await db.all(sql, params)
	return rows[0]?.[0] ?? null
}

export async function num(db: Db, sql: string, params?: SqlValue[]): Promise<number> {
	return Number((await scalar(db, sql, params)) ?? 0)
}

/** True when bytes start with the SQLite file header. */
export function hasSqliteHeader(bytes: Uint8Array): boolean {
	const header = 'SQLite format 3\0'
	if (bytes.byteLength < 512) return false
	for (let i = 0; i < header.length; i++) {
		if (bytes[i] !== header.charCodeAt(i)) return false
	}
	return true
}
