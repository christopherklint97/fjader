// Compaction (architecture.md section 6.5): folds a scene's update log into its stored state, and
// in the same transaction refreshes its plain text, its statistics and today's daily_words row.
import * as Y from 'yjs'
import { docFromYdoc, ydocFromStored } from '../../model/convert'
import { plainText, statsOf } from '../../model/text'
import type { SceneId, SceneStats } from '../../model/types'
import type { Ctx } from './context'
import { type Db, num } from './db'
import { localDay } from './env'

/** Today's daily_words row is created by the day's first change, with the manuscript's total
 * before that change as its start (docs/specs/12-word-targets.md). Call it in the change's
 * transaction, before the change. */
export async function startDay(db: Db, now: number): Promise<string> {
	const day = localDay(now)
	if ((await db.all('SELECT 1 FROM daily_words WHERE day = ?', [day])).length === 0) {
		const total = await manuscriptWords(db)
		await db.run('INSERT INTO daily_words (day, start_words, end_words) VALUES (?, ?, ?)', [
			day,
			total,
			total,
		])
	}
	return day
}

/** After a change in the same transaction: today's end is the manuscript's total now. */
export async function endDay(db: Db, day: string): Promise<void> {
	await db.run('UPDATE daily_words SET end_words = ? WHERE day = ?', [
		await manuscriptWords(db),
		day,
	])
}

/** Today starts from the manuscript as it is now: a new project's imported content, which is not
 * written today. */
export async function setDayStart(db: Db, now: number): Promise<void> {
	const total = await manuscriptWords(db)
	await db.run(
		'INSERT INTO daily_words (day, start_words, end_words) VALUES (?, ?, ?) ON CONFLICT (day) DO UPDATE SET start_words = excluded.start_words, end_words = excluded.end_words',
		[localDay(now), total, total],
	)
}

/** A tree change that can move the manuscript's total (creating, trashing, restoring, moving or
 * purging nodes), inside its transaction: counted in today's row like an edit. */
export async function countedChange(ctx: Ctx, change: () => Promise<void>): Promise<void> {
	const day = await startDay(ctx.db, ctx.env.now())
	await change()
	await endDay(ctx.db, day)
}

/** The word total of the manuscript: live scenes whose ancestors are all live. */
export function manuscriptWords(db: Db): Promise<number> {
	return num(
		db,
		`WITH RECURSIVE live(id) AS (
			SELECT id FROM node WHERE parent_id IS NULL AND trashed_at IS NULL
			UNION ALL
			SELECT n.id FROM node n JOIN live ON n.parent_id = live.id WHERE n.trashed_at IS NULL
		)
		SELECT coalesce(sum(words), 0) FROM node WHERE kind = 'scene' AND id IN live`,
	)
}

/** Writes a scene's plain text and statistics from its document. */
export async function storeText(db: Db, sceneId: SceneId, text: string, stats: SceneStats) {
	await db.run(
		'INSERT INTO doc_text (scene_id, body) VALUES (?, ?) ON CONFLICT (scene_id) DO UPDATE SET body = excluded.body',
		[sceneId, text],
	)
	await db.run('UPDATE node SET words = ?, chars = ?, blocks = ? WHERE id = ?', [
		stats.words,
		stats.chars,
		stats.blocks,
		sceneId,
	])
}

/** Compacts one scene if its log is not empty. Runs its own transaction; call it inside the
 * worker's serial chain. Returns true when it compacted. */
export async function compactScene(ctx: Ctx, sceneId: SceneId): Promise<boolean> {
	const { db } = ctx
	let stats: SceneStats | null = null
	const compacted = await db.transaction(async () => {
		const log = await db.all('SELECT seq, bytes FROM doc_update WHERE scene_id = ? ORDER BY seq', [
			sceneId,
		])
		if (log.length === 0) return false
		const stored = (
			await db.all('SELECT seq, state FROM doc_state WHERE scene_id = ?', [sceneId])
		)[0]
		const ydoc = ydocFromStored(
			(stored?.[1] as Uint8Array | undefined) ?? null,
			log.map((row) => row[1] as Uint8Array),
		)
		const seq = Math.max(Number(stored?.[0] ?? 0), Number(log[log.length - 1]?.[0] ?? 0))
		const state = Y.encodeStateAsUpdate(ydoc)
		await db.run(
			'INSERT INTO doc_state (scene_id, seq, state) VALUES (?, ?, ?) ON CONFLICT (scene_id) DO UPDATE SET seq = excluded.seq, state = excluded.state',
			[sceneId, seq, state],
		)
		await db.run('DELETE FROM doc_update WHERE scene_id = ? AND seq <= ?', [sceneId, seq])

		// A document this build cannot read is still folded, but its text and statistics are left
		// as they were: they cannot be computed.
		let doc: ReturnType<typeof docFromYdoc> | null = null
		try {
			doc = docFromYdoc(ydoc, ctx.profile)
		} catch {
			doc = null
		}
		ydoc.destroy()
		if (!doc) return true

		const day = await startDay(db, ctx.env.now())
		stats = statsOf(doc)
		await storeText(db, sceneId, plainText(doc), stats)
		await endDay(db, day)
		return true
	})
	const done = stats as SceneStats | null
	if (done) ctx.emit({ type: 'scene-stats', sceneId, ...done })
	return compacted
}

/** Compacts every scene with a non-empty log. A scene that fails keeps its log; the others are
 * still compacted. */
export async function compactAll(ctx: Ctx): Promise<void> {
	const rows = await ctx.db.all('SELECT DISTINCT scene_id FROM doc_update')
	for (const row of rows) {
		try {
			await compactScene(ctx, row[0] as SceneId)
		} catch {
			// The log is kept and folded at the next trigger.
		}
	}
}
