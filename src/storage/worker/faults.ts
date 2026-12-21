// Injected failures through the Db interface, for unit tests and the harness build's restart
// tests (docs/specs/03-storage-worker.md, criteria 2, 5 and 18). Never active in the app.
import type { Db, SqlValue } from './db'

export interface Faults {
	/** The next this-many outermost commits fail, rolling back everything inside them. */
	failCommits: number
	/** A statement for which this returns true fails. With 'full' it fails as SQLITE_FULL can:
	 * SQLite rolls back the whole transaction first. */
	failStatement: ((sql: string, params: SqlValue[]) => boolean | 'full') | null
}

export function noFaults(): Faults {
	return { failCommits: 0, failStatement: null }
}

export function withFaults(db: Db, faults: Faults): Db {
	let depth = 0
	const check = async (sql: string, params: SqlValue[] = []) => {
		const fail = faults.failStatement?.(sql, params)
		if (!fail) return
		if (fail === 'full') {
			await db.exec('ROLLBACK').catch(() => {})
			throw Object.assign(new Error(`injected failure: database or disk is full`), {
				resultCode: 13,
			})
		}
		throw new Error(`injected failure: ${sql}`)
	}
	return {
		async exec(sql) {
			await check(sql)
			return db.exec(sql)
		},
		async run(sql, params) {
			await check(sql, params)
			return db.run(sql, params)
		},
		async all(sql, params) {
			await check(sql, params)
			return db.all(sql, params)
		},
		async transaction(fn) {
			const outer = depth === 0
			depth++
			try {
				return await db.transaction(async () => {
					const result = await fn()
					if (outer && faults.failCommits > 0) {
						faults.failCommits--
						throw new Error('injected failure: commit')
					}
					return result
				})
			} finally {
				depth--
			}
		},
		exportFile: () => db.exportFile(),
		close: () => db.close(),
	}
}
