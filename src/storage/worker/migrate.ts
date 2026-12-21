// The migration runner (architecture.md section 5). PRAGMA user_version is the schema version.
// Every pending migration runs inside one transaction that also sets the new version, so a
// failure leaves the database exactly as it was, at a version the build that wrote it can open.
import { type Db, num } from './db'
import { failure, StorageFailure } from './errors'
import migration001 from './migrations/001'

export interface Migration {
	version: number
	up(db: Db): Promise<void>
}

export const MIGRATIONS: readonly Migration[] = [{ version: 1, up: migration001 }]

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

/** Runs every missing migration in one transaction. `backup` is called first when the database
 * already holds data (its version is at least 1). Returns the version reached. */
export async function migrate(
	db: Db,
	migrations: readonly Migration[],
	backup: () => Promise<void>,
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
			await db.run(`PRAGMA user_version = ${last.version}`)
			const broken = await db.all('PRAGMA foreign_key_check')
			if (broken.length > 0) throw new Error(`${broken.length} foreign key violations`)
		})
	} catch (error) {
		if (error instanceof StorageFailure) throw error
		throw failure(
			'migration-failed',
			`migration to version ${last.version} failed: ${String(error)}`,
		)
	} finally {
		await db.all('PRAGMA foreign_keys=on')
	}
	return last.version
}
