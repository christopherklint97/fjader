// Opens a file with Bun's SQLite, a stock library (docs/specs/13-backup.md, criterion 2), and
// prints what the browser tests check as JSON. The file is copied alone into a new directory
// first, so no write-ahead log can be read with it. Usage: bun tests/e2e/check-sqlite.ts <file>
import { Database } from 'bun:sqlite'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const source = process.argv[2]
if (!source) throw new Error('usage: bun tests/e2e/check-sqlite.ts <file>')
const dir = mkdtempSync(path.join(tmpdir(), 'fjader-check-'))
try {
	const file = path.join(dir, 'copy.db')
	copyFileSync(source, file)
	const header = readFileSync(file).subarray(0, 100)
	const db = new Database(file, { readonly: true })
	const one = (sql: string) => Object.values(db.query(sql).get() as object)[0]
	const tables = (
		db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
			name: string
		}[]
	).map((r) => r.name)
	const rows: Record<string, number> = {}
	for (const name of tables) rows[name] = Number(one(`SELECT count(*) FROM "${name}"`))
	const meta = Object.fromEntries(
		(db.query('SELECT key, value FROM meta').all() as { key: string; value: unknown }[]).map(
			(r) => [r.key, r.value],
		),
	)
	const result = {
		integrity: one('PRAGMA integrity_check'),
		userVersion: Number(one('PRAGMA user_version')),
		// Bytes 18 and 19 of the header are 2 for a database in write-ahead-log mode.
		walMode: header[18] === 2 || header[19] === 2,
		rows,
		meta,
	}
	db.close()
	// Reading must not have needed, or made, any other file.
	const extra = readdirSync(dir).filter((name) => name !== 'copy.db')
	console.log(JSON.stringify({ ...result, extra }))
} finally {
	rmSync(dir, { recursive: true, force: true })
}
