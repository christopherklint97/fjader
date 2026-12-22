// The state of an open project inside the storage worker, handed to every handler. Packages that
// replace a stub handler (architecture.md section 6.3) work through this.
import type { FormatProfile } from '../../model/profile'
import type { ProjectId } from '../../model/types'
import type { StorageEvent } from '../protocol'
import type { Db } from './db'
import type { WorkerEnv } from './env'
import { DEFAULT_CAP_BYTES } from './handlers/retention'
import type { Migration } from './migrate'
import { MIGRATIONS } from './migrate'
import type { WriteQueue } from './queue'

export interface WorkerOptions {
	migrations: readonly Migration[]
	/** Commit the queue this long after the first queued update arrived (section 6.4). */
	batchMs: number
	/** Retry a failed commit after this long. */
	retryMs: number
	/** Compact a scene when its log reaches this many updates or bytes (section 6.5). */
	compactCount: number
	compactBytes: number
	/** Run the session's integrity check this long after open, once writes are idle (section 12). */
	checkAfterMs: number
	/** The project-wide cap on the stored state of non-manual snapshots, in bytes (section 4.6). */
	snapshotCapBytes: number
	/** Called with the duration of every committed write batch, in ms (budget tests). */
	onBatch?: (ms: number) => void
}

export const DEFAULT_OPTIONS: WorkerOptions = {
	migrations: MIGRATIONS,
	batchMs: 250,
	retryMs: 250,
	compactCount: 200,
	compactBytes: 32 * 1024,
	checkAfterMs: 5000,
	snapshotCapBytes: DEFAULT_CAP_BYTES,
}

export interface Ctx {
	readonly env: WorkerEnv
	readonly options: WorkerOptions
	readonly projectId: ProjectId
	readonly db: Db
	readonly profile: FormatProfile
	readonly queue: WriteQueue
	emit(event: StorageEvent): void
	/** Runs fn after every database operation already queued; no two interleave. */
	serial<T>(fn: () => Promise<T>): Promise<T>
	/** Inside a transaction: sets changed_since_backup (section 5) and counts the change. */
	markChanged(): Promise<void>
	/** The change counter for markBackedUp (package 13); starts at a random value in every
	 * worker, so that only this worker's own tokens can match it. */
	readonly changes: number
	/** When the project last changed, for info.json. */
	readonly lastChangeAt: number
	/** Rewrites info.json from the database. */
	writeInfo(): Promise<void>
}

/** A handler's result whose buffers are transferred to the main thread instead of copied. */
export class WithTransfer<T> {
	constructor(
		readonly value: T,
		readonly transfer: ArrayBuffer[],
	) {}
}

/** bytes on an ArrayBuffer of their own, so that the buffer can be transferred. */
export function ownBuffer(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	if (
		bytes.buffer instanceof ArrayBuffer &&
		bytes.byteOffset === 0 &&
		bytes.byteLength === bytes.buffer.byteLength
	) {
		return bytes as Uint8Array<ArrayBuffer>
	}
	return new Uint8Array(bytes)
}
