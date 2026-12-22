// Snapshot handlers (architecture.md section 4.6, docs/specs/11-snapshots.md).
import * as Y from 'yjs'
import { docFromYdoc, ydocFromStored } from '../../../model/convert'
import { statsOf } from '../../../model/text'
import type { SceneId, SnapshotId } from '../../../model/types'
import type { SnapshotKind, SnapshotMeta } from '../../protocol'
import { compactScene } from '../compact'
import { type Ctx, ownBuffer, WithTransfer } from '../context'
import { num } from '../db'
import { failure } from '../errors'
import { applyRetention } from './retention'

/** A scene whose newest snapshot is younger than this gets no automatic one. */
export const AUTO_AFTER_MS = 30 * 60 * 1000
const KINDS: readonly SnapshotKind[] = ['manual', 'auto', 'pre-restore', 'pre-merge']
const MAX_NAME = 200

const COLUMNS = 'id, scene_id, created_at, kind, name, words'

function metaOf(row: readonly unknown[]): SnapshotMeta {
	return {
		id: row[0] as SnapshotId,
		sceneId: row[1] as SceneId,
		createdAt: Number(row[2]),
		// A file from elsewhere may hold anything.
		kind: KINDS.includes(row[3] as SnapshotKind) ? (row[3] as SnapshotKind) : 'manual',
		name: typeof row[4] === 'string' ? row[4] : null,
		words: Number(row[5]),
	}
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) return false
	for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false
	return true
}

/** Inserts a snapshot and applies retention; call inside a transaction. */
async function insertSnapshot(
	ctx: Ctx,
	sceneId: SceneId,
	kind: SnapshotKind,
	name: string | null,
	words: number,
	state: Uint8Array,
): Promise<SnapshotMeta> {
	const meta: SnapshotMeta = {
		id: crypto.randomUUID(),
		sceneId,
		createdAt: ctx.env.now(),
		kind,
		name,
		words,
	}
	await ctx.db.run(
		'INSERT INTO snapshot (id, scene_id, created_at, kind, name, words, bytes, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
		[meta.id, sceneId, meta.createdAt, kind, name, words, state.byteLength, state],
	)
	await applyRetention(ctx.db, sceneId, meta.createdAt, ctx.options.snapshotCapBytes)
	return meta
}

export const snapshotHandlers = {
	/** Commits what is queued for the scene, compacts it, and copies its state. */
	async createSnapshot(
		ctx: Ctx,
		sceneId: SceneId,
		kind: SnapshotKind,
		name?: string,
	): Promise<SnapshotMeta> {
		if (!KINDS.includes(kind)) throw failure('invalid', `unknown snapshot kind ${String(kind)}`)
		if (name !== undefined && (typeof name !== 'string' || name.length > MAX_NAME)) {
			throw failure('invalid', 'the snapshot name is not a short text')
		}
		const { db } = ctx
		const node = await db.all('SELECT kind FROM node WHERE id = ?', [sceneId])
		if (node.length === 0) throw failure('not-found', `no scene ${sceneId}`)
		if (node[0]?.[0] !== 'scene') throw failure('invalid', `${sceneId} is not a scene`)
		// Without this the snapshot could miss changes the writer has already made.
		if (ctx.queue.has(sceneId)) await ctx.queue.commit()
		await compactScene(ctx, sceneId)
		return db.transaction(async () => {
			const row = (
				await db.all(
					'SELECT d.state, n.words FROM doc_state d JOIN node n ON n.id = d.scene_id WHERE d.scene_id = ?',
					[sceneId],
				)
			)[0]
			if (!row) throw failure('not-found', `scene ${sceneId} has no document`)
			const meta = await insertSnapshot(
				ctx,
				sceneId,
				kind,
				name?.trim() ? name.trim() : null,
				Number(row[1]),
				row[0] as Uint8Array,
			)
			await ctx.markChanged()
			return meta
		})
	},

	/** Newest first, without states. */
	async listSnapshots(ctx: Ctx, sceneId: SceneId): Promise<SnapshotMeta[]> {
		const rows = await ctx.db.all(
			`SELECT ${COLUMNS} FROM snapshot WHERE scene_id = ? ORDER BY created_at DESC, id`,
			[sceneId],
		)
		return rows.map(metaOf)
	},

	async getSnapshot(ctx: Ctx, id: SnapshotId) {
		const row = (await ctx.db.all(`SELECT ${COLUMNS}, state FROM snapshot WHERE id = ?`, [id]))[0]
		if (!row) throw failure('not-found', `no snapshot ${String(id)}`)
		const state = ownBuffer(row[6] as Uint8Array)
		return new WithTransfer({ meta: metaOf(row), state }, [state.buffer])
	},

	async renameSnapshot(ctx: Ctx, id: SnapshotId, name: string): Promise<void> {
		if (typeof name !== 'string' || name.length > MAX_NAME) {
			throw failure('invalid', 'the snapshot name is not a short text')
		}
		await ctx.db.transaction(async () => {
			if ((await num(ctx.db, 'SELECT count(*) FROM snapshot WHERE id = ?', [id])) === 0) {
				throw failure('not-found', `no snapshot ${String(id)}`)
			}
			await ctx.db.run('UPDATE snapshot SET name = ? WHERE id = ?', [name.trim() || null, id])
			await ctx.markChanged()
		})
	},

	async deleteSnapshot(ctx: Ctx, id: SnapshotId): Promise<void> {
		await ctx.db.transaction(async () => {
			await ctx.db.run('DELETE FROM snapshot WHERE id = ?', [id])
			await ctx.markChanged()
		})
	},
}

/** Called by the write path inside the batch transaction, before the first update of a scene
 * opened in this session is stored (architecture.md section 4.6): keeps the scene as it was. */
export async function beforeFirstUpdate(ctx: Ctx, sceneId: SceneId): Promise<void> {
	const { db } = ctx
	const now = ctx.env.now()
	const newest = await db.all(
		'SELECT created_at FROM snapshot WHERE scene_id = ? ORDER BY created_at DESC LIMIT 1',
		[sceneId],
	)
	if (newest[0] && now - Number(newest[0][0]) <= AUTO_AFTER_MS) return
	const stored = (
		await db.all(
			'SELECT d.state, n.words FROM doc_state d JOIN node n ON n.id = d.scene_id WHERE d.scene_id = ?',
			[sceneId],
		)
	)[0]
	if (!stored) return
	let state = stored[0] as Uint8Array
	let words = Number(stored[1])
	const log = await db.all('SELECT bytes FROM doc_update WHERE scene_id = ? ORDER BY seq', [
		sceneId,
	])
	if (log.length > 0) {
		// The scene as it is now includes what was logged and not yet compacted.
		const ydoc = ydocFromStored(
			state,
			log.map((r) => r[0] as Uint8Array),
		)
		state = Y.encodeStateAsUpdate(ydoc)
		try {
			words = statsOf(docFromYdoc(ydoc, ctx.profile)).words
		} catch {
			// A document this build cannot read keeps the count of its last compaction.
		}
		ydoc.destroy()
	}
	if (words === 0) return
	const last = (
		await db.all('SELECT state FROM snapshot WHERE scene_id = ? ORDER BY created_at DESC LIMIT 1', [
			sceneId,
		])
	)[0]
	if (last && sameBytes(last[0] as Uint8Array, state)) return
	await insertSnapshot(ctx, sceneId, 'auto', null, words, state)
}
