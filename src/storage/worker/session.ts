// An open project inside the storage worker: the Ctx every handler receives.
import type { FormatProfile } from '../../model/profile'
import { prose } from '../../model/prose'
import type { ProjectId } from '../../model/types'
import type { StorageEvent } from '../protocol'
import { compactAll } from './compact'
import type { Ctx, WorkerOptions } from './context'
import type { Db } from './db'
import type { WorkerEnv } from './env'
import { projectInfo, writeInfo } from './info'
import { WriteQueue } from './queue'

export class Session implements Ctx {
	readonly profile: FormatProfile = prose
	readonly queue: WriteQueue
	changes = 0
	lastChangeAt: number

	constructor(
		readonly env: WorkerEnv,
		readonly options: WorkerOptions,
		readonly projectId: ProjectId,
		readonly db: Db,
		readonly emit: (event: StorageEvent) => void,
		readonly serial: <T>(fn: () => Promise<T>) => Promise<T>,
		private readonly releaseLock: () => void,
		lastChangeAt: number,
	) {
		this.lastChangeAt = lastChangeAt
		this.queue = new WriteQueue(this)
	}

	async markChanged(): Promise<void> {
		await this.db.run("UPDATE meta SET value = 1 WHERE key = 'changed_since_backup'")
		this.changes++
		this.lastChangeAt = this.env.now()
	}

	async writeInfo(): Promise<void> {
		await writeInfo(this.env, await projectInfo(this.db, this.projectId, this.lastChangeAt))
	}

	/** Section 6.4, step 5: commit at once, then compact, then rewrite info.json. Rejects when
	 * updates are left uncommitted. */
	async flush(): Promise<void> {
		let failed: unknown = null
		try {
			await this.queue.commit()
		} catch (error) {
			failed = error
		}
		await compactAll(this)
		await this.writeInfo()
		if (failed) throw failed
	}

	/** Flushes, compacts every scene with a log, checkpoints, closes the database, writes
	 * info.json and releases the lock. Rejects, after closing, when updates were left
	 * uncommitted. */
	async close(): Promise<void> {
		let failed: unknown = null
		try {
			await this.queue.commit()
		} catch (error) {
			failed = error
		}
		this.queue.stop()
		// Each step is attempted even if an earlier one failed: the lock must be released.
		const attempt = async <T>(fn: () => Promise<T>): Promise<T | null> => {
			try {
				return await fn()
			} catch (error) {
				failed ??= error
				return null
			}
		}
		await attempt(() => compactAll(this))
		await attempt(() => this.db.all('PRAGMA wal_checkpoint(TRUNCATE)'))
		const info = await attempt(() => projectInfo(this.db, this.projectId, this.lastChangeAt))
		await attempt(() => this.db.close())
		await attempt(() => this.env.release(this.projectId))
		if (info) await attempt(() => writeInfo(this.env, info))
		this.releaseLock()
		if (failed) throw failed
	}
}
