// Opening a project (architecture.md sections 5, 6.1 and 6.2; docs/specs/03-storage-worker.md):
// create, import from a backup file, or open an existing one. flush and close are Session's.

import { keyBetween } from '../../../model/order'
import { prose } from '../../../model/prose'
import type { NewProject, ProjectId, ProjectMeta } from '../../../model/types'
import type { StorageEvent } from '../../protocol'
import type { WorkerOptions } from '../context'
import { applyPragmas, type Db, hasSqliteHeader, PRAGMAS, scalar } from '../db'
import type { WorkerEnv } from '../env'
import { failure, StorageFailure, toStorageError } from '../errors'
import { readInfo } from '../info'
import { checkObjects, checkVersion, type Migration, migrate } from '../migrate'
import { Session } from '../session'
import { DEFAULT_MANUSCRIPT, FORMAT, initMeta, readMeta, writeMeta } from './meta'
import { insertNodes } from './tree'

export const PRE_MIGRATION_FILE = 'pre-migration.fjader'

export interface OpenParams {
	projectId: ProjectId
	create?: NewProject
	importFrom?: Uint8Array
	importTitle?: string
}

export interface Opener {
	env: WorkerEnv
	options: WorkerOptions
	emit(event: StorageEvent): void
	serial<T>(fn: () => Promise<T>): Promise<T>
}

function checkParams(p: OpenParams): void {
	if (typeof p !== 'object' || p === null) throw failure('invalid', 'no open parameters')
	if (typeof p.projectId !== 'string' || !/^[\w-]+$/.test(p.projectId)) {
		throw failure('invalid', 'the project id must be letters, digits, - and _')
	}
	if (p.create && p.importFrom) throw failure('invalid', 'create and importFrom are exclusive')
	if (p.create && (typeof p.create.title !== 'string' || typeof p.create.lang !== 'string')) {
		throw failure('invalid', 'create needs a title and a language')
	}
}

/** Opens a project and returns its session. On failure nothing is left held, and a project that
 * this call created or imported is removed again. */
export async function openProject(
	o: Opener,
	p: OpenParams,
): Promise<{ session: Session; meta: ProjectMeta }> {
	checkParams(p)
	const { env, options } = o
	if (!(await env.available())) throw failure('unavailable', 'this browser offers no OPFS')
	const releaseLock = await env.lock(p.projectId, () => o.emit({ type: 'lock-waiting' }))
	const mode = p.create ? 'create' : p.importFrom !== undefined ? 'import' : 'open'
	let made = false
	let db: Db | null = null
	try {
		const exists = await env.exists(p.projectId)
		if (mode !== 'open' && exists) throw failure('invalid', `project ${p.projectId} exists`)
		if (mode === 'open' && !exists) throw failure('not-found', `no project ${p.projectId}`)
		if (mode === 'import') {
			const bytes = p.importFrom
			if (!(bytes instanceof Uint8Array) || !hasSqliteHeader(bytes)) {
				throw failure('corrupt', 'the file is not a SQLite database')
			}
			made = true
			await env.importDatabase(p.projectId, bytes)
		}
		made ||= mode === 'create'
		db = await env.openDatabase(p.projectId)
		const opened = db
		// The storage layer has no shared memory, so a database in WAL mode can be read only in
		// exclusive locking mode: set it before the first read. It writes nothing to the file.
		// trusted_schema is off before an imported file's schema is read.
		await opened.all(PRAGMAS[0] as string)
		await opened.all(PRAGMAS[1] as string)

		// Nothing writes to the file before its version is known to be one this build can open.
		if (mode === 'import') await checkBackup(opened, options.migrations)
		const version = await checkVersion(opened, options.migrations)
		if (mode === 'open' && version === 0) {
			if ((await scalar(opened, 'SELECT count(*) FROM sqlite_master')) === 0) {
				// A create that never finished: its one transaction did not commit.
				made = true
				throw failure('not-found', `no project ${p.projectId}`)
			}
			throw failure('corrupt', 'the database has no schema')
		}
		await applyPragmas(opened)

		const now = env.now()
		const previous = mode === 'open' ? await readInfo(env, p.projectId) : null
		const session = new Session(
			env,
			options,
			p.projectId,
			opened,
			o.emit,
			o.serial,
			releaseLock,
			previous?.updatedAt ?? now,
		)
		const create = p.create
		// A new project's meta and first scene are written in the transaction that creates the
		// schema: a kill in between leaves no project that has a schema but no content.
		const seed = create
			? async () => {
					await initMeta(opened, {
						projectId: p.projectId,
						title: create.title,
						profile: prose.id,
						lang: create.lang,
						createdAt: now,
						lastPosition: null,
						lastBackupAt: null,
						changedSinceBackup: false,
						targetWords: null,
						targetDaily: null,
						manuscript: DEFAULT_MANUSCRIPT,
					})
					await insertNodes(session, [
						{
							id: crypto.randomUUID(),
							parentId: null,
							ord: keyBetween(null, null),
							kind: 'scene',
							title: '',
							synopsis: '',
							status: 'none',
							labels: [],
							words: 0,
							chars: 0,
							blocks: 1,
							createdAt: now,
							updatedAt: now,
							trashedAt: null,
						},
					])
				}
			: undefined
		await migrate(
			opened,
			options.migrations,
			async () => {
				await opened.all('PRAGMA wal_checkpoint(TRUNCATE)')
				await env.writeFile(p.projectId, PRE_MIGRATION_FILE, await opened.exportFile())
			},
			seed,
		)
		if ((await scalar(opened, "SELECT value FROM meta WHERE key = 'format'")) !== FORMAT) {
			throw failure('corrupt', 'the database is not a Fjäder project')
		}
		if (mode === 'import') {
			// The backup's own last_backup_at and changed_since_backup are kept (package 13).
			await opened.transaction(() =>
				writeMeta(opened, {
					projectId: p.projectId,
					...(typeof p.importTitle === 'string' ? { title: p.importTitle } : {}),
				}),
			)
			await opened.all('PRAGMA wal_checkpoint(TRUNCATE)')
		}
		await session.writeInfo()
		session.scheduleCheck()
		return { session, meta: await readMeta(opened) }
	} catch (error) {
		await db?.close().catch(() => {})
		if (made) await env.removeProject(p.projectId).catch(() => {})
		else await env.release(p.projectId).catch(() => {})
		releaseLock()
		if (error instanceof StorageFailure) throw error
		const mapped = toStorageError(error, mode === 'import' ? 'corrupt' : 'io')
		throw failure(mapped.code, mapped.message)
	}
}

/** A backup must be an intact SQLite database whose meta table names the Fjäder format. */
async function checkBackup(db: Db, migrations: readonly Migration[]): Promise<void> {
	let ok: unknown
	try {
		ok = await scalar(db, 'PRAGMA quick_check')
	} catch (error) {
		throw failure('corrupt', `the file is damaged: ${String(error)}`)
	}
	if (ok !== 'ok') throw failure('corrupt', `the file is damaged: ${String(ok)}`)
	let format: unknown
	try {
		format = await scalar(db, "SELECT value FROM meta WHERE key = 'format'")
	} catch {
		format = null
	}
	if (format !== FORMAT) throw failure('corrupt', 'the file is not a Fjäder backup')
	await checkObjects(db, migrations)
}
