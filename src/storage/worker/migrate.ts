// The migration runner (architecture.md section 5). PRAGMA user_version is the schema version.
// Every pending migration runs inside one transaction that also sets the new version, so a
// failure leaves the database exactly as it was, at a version the build that wrote it can open.
import { type Db, num } from './db'
import { failure } from './errors'
import migration001, { OBJECTS_1 } from './migrations/001'

export interface Migration {
	version: number
	/** Every table and index of the schema after this migration, by name, not counting SQLite's
	 * own `sqlite_` objects. An imported file at this version must have exactly these. */
	objects: readonly string[]
	up(db: Db): Promise<void>
}

export const MIGRATIONS: readonly Migration[] = [
	{ version: 1, objects: OBJECTS_1, up: migration001 },
]

export function latestVersion(migrations: readonly Migration[]): number {
	return migrations.reduce((max, m) => Math.max(max, m.version), 0)
}

export function schemaVersion(db: Db): Promise<number> {
	return num(db, 'PRAGMA user_version')
}

/** Rejects a database written by a newer build, before anything touches it. */
export async function checkVersion(db: Db, migrations: readonly Migration[]): Promise<number> {
	const version = await schemaVersion(db)
	const latest = latestVersion(migrations)
	if (version > latest) {
		throw failure('newer-schema', `schema version ${version} is newer than ${latest}`)
	}
	return version
}

/** An imported file's schema must be exactly the one its version names: only tables and indexes,
 * no triggers or views, nothing missing and nothing extra. A version newer than this build is
 * left to checkVersion. */
export async function checkObjects(db: Db, migrations: readonly Migration[]): Promise<void> {
	const version = await schemaVersion(db)
	if (version < 1) throw failure('corrupt', 'the file has no schema version')
	const migration = migrations.find((m) => m.version === version)
	if (!migration) {
		if (version > latestVersion(migrations)) return
		throw failure('corrupt', `no schema version ${version} exists`)
	}
	const expected = new Set(migration.objects)
	const found = new Set<string>()
	for (const [type, name] of await db.all('SELECT type, name FROM sqlite_master')) {
		if (type !== 'table' && type !== 'index') {
			throw failure('corrupt', `the file has a ${String(type)}, ${String(name)}`)
		}
		if (String(name).startsWith('sqlite_')) continue
		if (!expected.has(String(name)))
			throw failure('corrupt', `the file has an unknown ${type} ${name}`)
		found.add(String(name))
	}
	for (const name of expected) {
		if (!found.has(name)) throw failure('corrupt', `the file has no ${name}`)
	}
}

/** Runs every missing migration in one transaction. `backup` is called first when the database
 * already holds data (its version is at least 1). `seed` fills a new database inside the same
 * transaction, so that a project never exists with a schema but no content. Returns the version
 * reached. */
export async function migrate(
	db: Db,
	migrations: readonly Migration[],
	backup: () => Promise<void>,
	seed?: () => Promise<void>,
): Promise<number> {
	const from = await checkVersion(db, migrations)
	const pending = migrations.filter((m) => m.version > from).sort((a, b) => a.version - b.version)
	const last = pending[pending.length - 1]
	if (!last) return from
	if (from >= 1) {
		try {
			await backup()
		} catch (error) {
			throw failure('migration-failed', `could not copy the database first: ${String(error)}`)
		}
	}
	// foreign_keys cannot change inside a transaction; off, a migration may rebuild a table.
	await db.all('PRAGMA foreign_keys=off')
	try {
		await db.transaction(async () => {
			for (const migration of pending) await migration.up(db)
			if (from === 0) await seed?.()
			await db.run(`PRAGMA user_version = ${last.version}`)
			const broken = await db.all('PRAGMA foreign_key_check')
			if (broken.length > 0) throw new Error(`${broken.length} foreign key violations`)
		})
	} catch (error) {
		// A new database fails as its cause says (quota, io); only an existing one is migrated.
		if (from === 0) throw error
		const message = error instanceof Error ? error.message : String(error)
		throw failure('migration-failed', `migration to version ${last.version} failed: ${message}`)
	} finally {
		await db.all('PRAGMA foreign_keys=on')
	}
	return last.version
}
