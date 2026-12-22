// The write path (architecture.md section 6.4). Updates are queued as they arrive and committed in
// one transaction 250 ms after the first of them; each scene's part is written under its own
// savepoint, so one scene's failure does not cost the others their commit.
import * as Y from 'yjs'
import type { SceneId } from '../../model/types'
import type { StorageError } from '../protocol'
import { compactScene } from './compact'
import type { Ctx } from './context'
import { num, TransactionLost } from './db'
import { StorageFailure, toStorageError } from './errors'
import { beforeFirstUpdate } from './handlers/snapshots'

interface Pending {
	seq: number
	bytes: Uint8Array
	at: number
}

type Outcome =
	| { kind: 'stored'; seq: number; inserted: boolean; first: boolean; count: number; bytes: number }
	| { kind: 'discarded'; seq: number }
	| { kind: 'invalid'; message: string }
	| { kind: 'failed'; error: StorageError }

/** A scene's part of a batch that can never be stored as sent. */
class InvalidPart extends Error {}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) return false
	for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false
	return true
}

export class WriteQueue {
	private pending = new Map<SceneId, Pending[]>()
	private timer: ReturnType<typeof setTimeout> | null = null
	/** Consecutive commits that failed as a whole. */
	private attempts = 0
	/** Consecutive failures of each scene's part. */
	private sceneAttempts = new Map<SceneId, number>()
	/** Scenes opened in this session that have not received an update yet. */
	private fresh = new Set<SceneId>()
	/** Scenes opened and not yet closed. A read of one of them (an export, a backup, a prefetch)
	 * is not a new sitting: only a scene that was closed, or never opened, becomes fresh. */
	private open = new Set<SceneId>()
	/** Scenes whose automatic snapshot could not be stored (the database was full): their update
	 * is stored without one, instead of failing again. Cleared when the scene is opened. */
	private skipAuto = new Set<SceneId>()
	/** Scenes whose part of a batch was refused as invalid. Their later updates are refused too
	 * until the scene is opened again, so that no update is stored past a gap. */
	private refused = new Set<SceneId>()
	private stopped = false

	constructor(private readonly ctx: Ctx) {}

	add(sceneId: SceneId, seq: number, bytes: Uint8Array): void {
		if (this.stopped) return
		const list = this.pending.get(sceneId)
		const update = { seq, bytes, at: this.ctx.env.now() }
		if (list) list.push(update)
		else this.pending.set(sceneId, [update])
		this.schedule(this.ctx.options.batchMs)
	}

	/** Updates waiting to be committed, for one scene or for all. */
	has(sceneId?: SceneId): boolean {
		return sceneId === undefined ? this.pending.size > 0 : this.pending.has(sceneId)
	}

	opened(sceneId: SceneId): void {
		if (!this.open.has(sceneId)) {
			this.open.add(sceneId)
			this.fresh.add(sceneId)
		}
		this.refused.delete(sceneId)
		this.skipAuto.delete(sceneId)
	}

	closed(sceneId: SceneId): void {
		this.open.delete(sceneId)
		this.fresh.delete(sceneId)
	}

	/** Stops the timers; nothing more is queued. */
	stop(): void {
		this.stopped = true
		if (this.timer !== null) clearTimeout(this.timer)
		this.timer = null
	}

	private schedule(ms: number): void {
		if (this.timer !== null || this.pending.size === 0 || this.stopped) return
		this.timer = setTimeout(() => {
			this.timer = null
			this.ctx
				.serial(() => this.commit())
				.catch(() => {
					// Reported as write-error; the retry is already scheduled.
				})
		}, ms)
	}

	/** Puts updates back in front of any that arrived meanwhile. */
	private requeue(sceneId: SceneId, updates: Pending[]): void {
		const newer = this.pending.get(sceneId) ?? []
		this.pending.delete(sceneId)
		this.pending.set(sceneId, [...updates, ...newer])
	}

	/** Commits everything queued. Call inside the serial chain. Rejects when updates are left in
	 * the queue because their commit failed; they are retried. */
	async commit(): Promise<void> {
		if (this.timer !== null) clearTimeout(this.timer)
		this.timer = null
		if (this.pending.size === 0) return
		const { db, emit, options } = this.ctx
		const batch = this.pending
		this.pending = new Map()
		const outcomes = new Map<SceneId, Outcome>()
		const started = performance.now()
		try {
			await db.transaction(async () => {
				let changed = false
				for (const [sceneId, updates] of batch) {
					try {
						const outcome = await db.transaction(() => this.writeScene(sceneId, updates))
						outcomes.set(sceneId, outcome)
						if (outcome.kind === 'stored' && outcome.inserted) changed = true
					} catch (error) {
						// The whole transaction is gone: every scene's part is retried.
						if (error instanceof TransactionLost) throw error
						outcomes.set(
							sceneId,
							error instanceof InvalidPart
								? { kind: 'invalid', message: error.message }
								: { kind: 'failed', error: toStorageError(error) },
						)
					}
				}
				if (changed) await this.ctx.markChanged()
			})
		} catch (cause) {
			for (const [sceneId, updates] of batch) this.requeue(sceneId, updates)
			this.attempts++
			const error = toStorageError(cause)
			emit({ type: 'write-error', error, attempts: this.attempts })
			this.schedule(options.retryMs)
			throw new StorageFailure(error.code, error.message)
		}
		options.onBatch?.(performance.now() - started)
		this.attempts = 0

		const compact: SceneId[] = []
		let failed: StorageError | null = null
		for (const [sceneId, outcome] of outcomes) {
			if (outcome.kind === 'failed') {
				this.requeue(sceneId, batch.get(sceneId) ?? [])
				const attempts = (this.sceneAttempts.get(sceneId) ?? 0) + 1
				this.sceneAttempts.set(sceneId, attempts)
				emit({ type: 'write-error', error: outcome.error, attempts, sceneId })
				failed = outcome.error
				continue
			}
			this.sceneAttempts.delete(sceneId)
			if (outcome.kind === 'stored') {
				if (outcome.first) this.fresh.delete(sceneId)
				emit({ type: 'durable', sceneId, seq: outcome.seq })
				if (
					outcome.inserted &&
					(outcome.count >= options.compactCount || outcome.bytes >= options.compactBytes)
				) {
					compact.push(sceneId)
				}
			} else if (outcome.kind === 'discarded') {
				this.fresh.delete(sceneId)
				emit({ type: 'discarded', sceneId, seq: outcome.seq })
			} else {
				this.refused.add(sceneId)
				emit({
					type: 'write-error',
					error: { code: 'invalid', message: outcome.message },
					attempts: 1,
					sceneId,
				})
			}
		}
		for (const sceneId of compact) {
			try {
				await compactScene(this.ctx, sceneId)
			} catch {
				// The log is kept and folded at the next trigger.
			}
		}
		if (failed) {
			this.schedule(options.retryMs)
			throw new StorageFailure(failed.code, failed.message)
		}
	}

	/** One scene's part of a batch, inside its savepoint (section 6.4, step 3). */
	private async writeScene(sceneId: SceneId, updates: Pending[]): Promise<Outcome> {
		const { db } = this.ctx
		const sorted = [...updates].sort((a, b) => a.seq - b.seq)
		const seq = sorted[sorted.length - 1]?.seq ?? 0
		const node = await db.all('SELECT kind FROM node WHERE id = ?', [sceneId])
		if (node.length === 0) return { kind: 'discarded', seq }
		if (node[0]?.[0] !== 'scene') throw new InvalidPart(`${sceneId} is not a scene`)
		if (this.refused.has(sceneId)) {
			throw new InvalidPart(`an earlier change to ${sceneId} was refused; open the scene again`)
		}
		const stateSeq = await num(db, 'SELECT seq FROM doc_state WHERE scene_id = ?', [sceneId])
		// The highest sequence number stored; the next new update must follow it directly.
		let last = Math.max(
			stateSeq,
			await num(db, 'SELECT max(seq) FROM doc_update WHERE scene_id = ?', [sceneId]),
		)
		let inserted = false
		let first = false
		for (const update of sorted) {
			if (!Number.isSafeInteger(update.seq) || update.seq < 1) {
				throw new InvalidPart(`sequence number ${update.seq} is not a positive integer`)
			}
			if (!(update.bytes instanceof Uint8Array)) throw new InvalidPart('an update is not bytes')
			// Already folded into the stored state: a re-send after a restart.
			if (update.seq <= stateSeq) continue
			const row = await db.all('SELECT bytes FROM doc_update WHERE scene_id = ? AND seq = ?', [
				sceneId,
				update.seq,
			])
			if (row.length > 0) {
				if (sameBytes(row[0]?.[0] as Uint8Array, update.bytes)) continue
				throw new InvalidPart(`two different changes claim sequence number ${update.seq}`)
			}
			if (update.seq > last + 1) {
				throw new InvalidPart(`sequence number ${update.seq} follows ${last}: changes are missing`)
			}
			try {
				Y.decodeUpdate(update.bytes)
			} catch (error) {
				throw new InvalidPart(`change ${update.seq} is not a document update: ${String(error)}`)
			}
			if (!inserted && this.fresh.has(sceneId)) {
				// The snapshot is a courtesy: when it cannot be stored, the writer's change still is.
				if (!this.skipAuto.has(sceneId)) {
					try {
						await db.transaction(() => beforeFirstUpdate(this.ctx, sceneId))
					} catch (error) {
						if (error instanceof TransactionLost) {
							// The whole batch is rolled back and retried, without the snapshot.
							this.skipAuto.add(sceneId)
							throw error
						}
					}
				}
				first = true
			}
			await db.run('INSERT INTO doc_update (scene_id, seq, at, bytes) VALUES (?, ?, ?, ?)', [
				sceneId,
				update.seq,
				update.at,
				update.bytes,
			])
			last = update.seq
			inserted = true
		}
		let count = 0
		let bytes = 0
		if (inserted) {
			const stats = await db.all(
				'SELECT count(*), coalesce(sum(length(bytes)), 0) FROM doc_update WHERE scene_id = ?',
				[sceneId],
			)
			count = Number(stats[0]?.[0] ?? 0)
			bytes = Number(stats[0]?.[1] ?? 0)
		}
		return { kind: 'stored', seq, inserted, first, count, bytes }
	}
}
