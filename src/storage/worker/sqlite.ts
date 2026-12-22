// The only file that imports the SQLite package or names its storage layer (architecture.md
// section 6.2): the official SQLite WASM build with `opfs-sahpool`, one pool per project on
// fjader/projects/<projectId>/db/ under a storage-layer name unique to the project.
import sqlite3InitModule, {
	type Database,
	type PreparedStatement,
	type SAHPoolUtil,
	type Sqlite3Static,
	type SqlValue as WasmValue,
} from '@sqlite.org/sqlite-wasm'
import type { ProjectId } from '../../model/types'
import { type Db, type RawDb, type SqlValue, toDb } from './db'

export type { Db } from './db'

/** The database's name inside its project's pool. */
const DB_NAME = '/project.db'

let module: Promise<Sqlite3Static> | null = null
function sqlite(): Promise<Sqlite3Static> {
	const quiet = () => {}
	module ??= (sqlite3InitModule as unknown as (o: object) => Promise<Sqlite3Static>)({
		print: quiet,
		printErr: quiet,
	})
	return module
}

export function databaseDirectory(projectId: ProjectId): string {
	return `fjader/projects/${projectId}/db`
}

const pools = new Map<ProjectId, SAHPoolUtil>()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The project's pool, installed on first use. A worker that has just ended may still hold the
 * files' access handles for a moment, so installing is retried for a few seconds. A failed
 * attempt never deletes the files (preserveOnInitFailure). */
async function pool(projectId: ProjectId): Promise<SAHPoolUtil> {
	const existing = pools.get(projectId)
	if (existing) {
		if (existing.isPaused()) await existing.unpauseVfs()
		return existing
	}
	const sqlite3 = await sqlite()
	let lastError: unknown = null
	for (let attempt = 0; attempt < 12; attempt++) {
		try {
			const installed = await sqlite3.installOpfsSAHPoolVfs({
				name: `fjader-${projectId}`,
				directory: databaseDirectory(projectId),
				initialCapacity: 6,
				clearOnInit: false,
				preserveOnInitFailure: true,
				forceReinitIfPreviouslyFailed: true,
			} as Parameters<Sqlite3Static['installOpfsSAHPoolVfs']>[0])
			pools.set(projectId, installed)
			return installed
		} catch (error) {
			lastError = error
			await sleep(50 * (attempt + 1))
		}
	}
	throw lastError
}

/** sqlite3_get_autocommit, which the package binds but does not declare. */
type Autocommit = { sqlite3_get_autocommit(db: unknown): number }

function raw(sqlite3: Sqlite3Static, db: Database, exportFile: () => Uint8Array): RawDb {
	const statements = new Map<string, PreparedStatement>()
	const prepared = (sql: string) => {
		let statement = statements.get(sql)
		if (!statement) {
			statement = db.prepare(sql)
			statements.set(sql, statement)
		}
		return statement
	}
	const step = (sql: string, params: SqlValue[] | undefined, rows: SqlValue[][] | null) => {
		const statement = prepared(sql)
		try {
			if (params && params.length > 0) statement.bind(params as WasmValue[])
			while (statement.step()) if (rows) rows.push(statement.get([]) as SqlValue[])
		} finally {
			statement.reset(true)
		}
	}
	return {
		exec(sql) {
			db.exec(sql)
		},
		run(sql, params) {
			step(sql, params, null)
		},
		all(sql, params) {
			const rows: SqlValue[][] = []
			step(sql, params, rows)
			return rows
		},
		inTransaction() {
			return (sqlite3.capi as unknown as Autocommit).sqlite3_get_autocommit(db.pointer) === 0
		},
		exportFile,
		close() {
			for (const statement of statements.values()) statement.finalize()
			statements.clear()
			db.close()
		},
	}
}

/** Whether the project's database directory exists. Never creates anything. */
export async function databaseExists(projectId: ProjectId): Promise<boolean> {
	try {
		let dir = await navigator.storage.getDirectory()
		for (const name of databaseDirectory(projectId).split('/')) {
			dir = await dir.getDirectoryHandle(name)
		}
		return true
	} catch {
		return false
	}
}

/** Opens the project's database, creating it when missing. No pragmas are applied. */
export async function openDatabase(projectId: ProjectId): Promise<Db> {
	const util = await pool(projectId)
	const db = new util.OpfsSAHPoolDb(DB_NAME)
	return toDb(raw(await sqlite(), db, () => util.exportFile(DB_NAME)))
}

/** The database file and its write-ahead log as stored, without opening the database; null
 * when the project has no database file. */
export async function readDatabaseFiles(
	projectId: ProjectId,
): Promise<{ main: Uint8Array; wal: Uint8Array | null } | null> {
	if (!(await databaseExists(projectId))) return null
	const util = await pool(projectId)
	const names = util.getFileNames()
	if (!names.includes(DB_NAME)) return null
	const wal = `${DB_NAME}-wal`
	return {
		main: util.exportFile(DB_NAME),
		wal: names.includes(wal) ? util.exportFile(wal) : null,
	}
}

/** Stores bytes as the project's database file. */
export async function importDatabase(projectId: ProjectId, bytes: Uint8Array): Promise<void> {
	const util = await pool(projectId)
	await util.importDb(DB_NAME, bytes)
}

/** Releases the pool's access handles so another worker can open the project. The database
 * must be closed first. */
export async function releaseDatabase(projectId: ProjectId): Promise<void> {
	const util = pools.get(projectId)
	if (util && !util.isPaused()) util.pauseVfs()
}

/** Removes this worker's pool and its directory, releasing its handles. The database must be
 * closed first. Without an installed pool there is nothing held, and nothing to do here. */
export async function removeDatabase(projectId: ProjectId): Promise<void> {
	const util = pools.get(projectId)
	pools.delete(projectId)
	if (util) {
		if (util.isPaused()) await util.unpauseVfs()
		await util.removeVfs()
	}
}

/** A database held only in memory, from a database file's bytes (the backup export stamps its
 * copy with it, package 13). */
export async function openInMemory(bytes: Uint8Array): Promise<Db> {
	const sqlite3 = await sqlite()
	const copy = new Uint8Array(bytes)
	// A file written in WAL mode says so in bytes 18 and 19; in memory it must be a rollback file.
	if (copy.byteLength > 19) {
		copy[18] = 1
		copy[19] = 1
	}
	const db = new sqlite3.oo1.DB()
	const pointer = sqlite3.wasm.allocFromTypedArray(copy)
	const flags =
		sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE
	const rc = sqlite3.capi.sqlite3_deserialize(
		db.pointer as never,
		'main',
		pointer,
		copy.byteLength,
		copy.byteLength,
		flags,
	)
	db.checkRc(rc)
	return toDb(raw(sqlite3, db, () => sqlite3.capi.sqlite3_js_db_export(db)))
}

export async function sqliteVersion(): Promise<string> {
	return (await sqlite()).version.libVersion
}
