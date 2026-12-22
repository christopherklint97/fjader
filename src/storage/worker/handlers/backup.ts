// Backup and diagnostics handlers (docs/specs/13-backup.md; architecture.md sections 5, 6 and 12):
// the backup export, its stamp on the live project, the database's figures, the integrity check,
// and the raw project file for the screens of a project that does not open.
import type { ProjectId } from '../../../model/types'
import type { BackupExport } from '../../protocol'
import { compactAll } from '../compact'
import { type Ctx, ownBuffer, WithTransfer } from '../context'
import { type Db, num, scalar } from '../db'
import type { WorkerEnv } from '../env'
import { failure } from '../errors'
import { databaseBytes } from '../info'
import { schemaVersion } from '../migrate'
import { applyWal } from '../wal'
import { readMeta, writeMeta } from './meta'

function isTime(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export const backupHandlers = {
	/** Commits the queue, compacts every scene with a log, checkpoints and copies the database
	 * file. The copy, not the live project, is stamped as backed up at the export time. */
	async exportBackup(ctx: Ctx): Promise<WithTransfer<BackupExport>> {
		// Everything the main thread sent before this request is in the queue: it must be in the
		// file. A commit that fails fails the export.
		await ctx.queue.commit()
		await compactAll(ctx)
		const [checkpoint] = await ctx.db.all('PRAGMA wal_checkpoint(TRUNCATE)')
		if (!checkpoint || Number(checkpoint[0]) !== 0) {
			throw failure('io', 'the write-ahead log could not be folded into the database file')
		}
		const exportedAt = ctx.env.now()
		const token = ctx.changes
		const file = await ctx.db.exportFile()
		const copy = await ctx.env.openInMemory(file)
		let bytes: Uint8Array<ArrayBuffer>
		try {
			await copy.transaction(() =>
				writeMeta(copy, { lastBackupAt: exportedAt, changedSinceBackup: false }),
			)
			bytes = ownBuffer(await copy.exportFile())
		} finally {
			await copy.close()
		}
		return new WithTransfer({ bytes, exportedAt, token }, [bytes.buffer])
	},

	/** Records a backup whose file was saved: last_backup_at becomes exportedAt (unless a later
	 * backup is already recorded), and changed_since_backup is cleared only when nothing has
	 * changed since that export. Not itself a change (section 5). */
	async markBackedUp(ctx: Ctx, b: { exportedAt: number; token: number }): Promise<void> {
		if (typeof b !== 'object' || b === null || !isTime(b.exportedAt) || !isTime(b.token)) {
			throw failure('invalid', 'markBackedUp needs an export time and a token')
		}
		await ctx.db.transaction(async () => {
			const meta = await readMeta(ctx.db)
			const unchanged = ctx.changes === b.token
			const later = meta.lastBackupAt === null || b.exportedAt >= meta.lastBackupAt
			await writeMeta(ctx.db, {
				...(later ? { lastBackupAt: b.exportedAt } : {}),
				...(unchanged ? { changedSinceBackup: false } : {}),
			})
		})
		// The library's storage settings show the date from info.json.
		await ctx.writeInfo().catch(() => {})
	},

	async stats(ctx: Ctx) {
		const pageSize = await num(ctx.db, 'PRAGMA page_size')
		return {
			bytes: await databaseBytes(ctx.db),
			freeBytes: (await num(ctx.db, 'PRAGMA freelist_count')) * pageSize,
			schemaVersion: await schemaVersion(ctx.db),
			sqliteVersion: String(await scalar(ctx.db, 'SELECT sqlite_version()')),
		}
	},

	/** `PRAGMA quick_check`: ok, or what it found. */
	check(ctx: Ctx): Promise<{ ok: boolean; detail: string }> {
		return quickCheck(ctx.db)
	},
}

const message = (error: unknown) => String(error instanceof Error ? error.message : error)

async function quickCheck(db: Db): Promise<{ ok: boolean; detail: string }> {
	let rows: unknown[][]
	try {
		rows = await db.all('PRAGMA quick_check')
	} catch (error) {
		return { ok: false, detail: message(error) }
	}
	const detail = rows.map((row) => String(row[0])).join('\n')
	return { ok: detail === 'ok', detail }
}

/** The project's database file as SQLite would read it, without opening the database: the main
 * file with the committed frames of its write-ahead log applied. The caller holds the lock. */
async function projectBytes(env: WorkerEnv, projectId: ProjectId): Promise<Uint8Array> {
	const files = await env.readDatabaseFiles(projectId)
	if (!files) throw failure('not-found', `no project ${projectId}`)
	return applyWal(files.main, files.wal)
}

export async function readProjectFile(
	env: WorkerEnv,
	projectId: ProjectId,
): Promise<WithTransfer<Uint8Array>> {
	const bytes = ownBuffer(await projectBytes(env, projectId))
	return new WithTransfer(bytes, [bytes.buffer])
}

/** `PRAGMA quick_check` on a copy of the project's file in memory, so that the project itself is
 * neither opened, migrated nor written (the storage settings check projects that are not open).
 * The caller holds the lock. */
export async function checkProjectFile(
	env: WorkerEnv,
	projectId: ProjectId,
): Promise<{ ok: boolean; detail: string }> {
	const bytes = await projectBytes(env, projectId)
	let copy: Db
	try {
		copy = await env.openInMemory(bytes)
	} catch (error) {
		return { ok: false, detail: message(error) }
	}
	try {
		return await quickCheck(copy)
	} finally {
		await copy.close()
	}
}
