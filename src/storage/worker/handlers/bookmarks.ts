// Bookmark handlers (architecture.md section 4.4, docs/specs/10-navigation.md). A bookmark names
// a scene and the plain-text offset of a paragraph's start; it follows its scene into the Trash
// (not listed) and out again, and goes with the scene when that is deleted for good (the table's
// foreign key).
import { manuscriptOrder } from '../../../model/tree'
import type { NodeRow, SceneId } from '../../../model/types'
import type { Bookmark } from '../../protocol'
import type { Ctx } from '../context'
import { num } from '../db'
import { failure } from '../errors'

const MAX_LABEL = 200

/** The columns manuscriptOrder reads, as a row (the rest is not needed to order scenes). */
function treeRow(row: readonly unknown[]): NodeRow {
	return {
		id: String(row[0]),
		parentId: row[1] === null ? null : String(row[1]),
		ord: String(row[2]),
		kind: row[3] === 'folder' ? 'folder' : 'scene',
		trashedAt: row[4] === null ? null : Number(row[4]),
	} as NodeRow
}

export const bookmarkHandlers = {
	/** Bookmarks of live scenes: manuscript order, then offset. */
	async listBookmarks(ctx: Ctx): Promise<Bookmark[]> {
		const rows = await ctx.db.all(
			'SELECT id, scene_id, offset, label, created_at FROM bookmark ORDER BY offset, created_at, id',
		)
		if (rows.length === 0) return []
		const nodes = (await ctx.db.all('SELECT id, parent_id, ord, kind, trashed_at FROM node')).map(
			treeRow,
		)
		const order = new Map<SceneId, number>(manuscriptOrder(nodes).map((id, i) => [id, i]))
		const marks: Bookmark[] = []
		for (const row of rows) {
			if (!order.has(String(row[1]))) continue
			marks.push({
				id: String(row[0]),
				sceneId: String(row[1]),
				offset: Number(row[2]),
				label: String(row[3]),
				createdAt: Number(row[4]),
			})
		}
		// The sort is stable: offset order within a scene is kept.
		return marks.sort((a, b) => (order.get(a.sceneId) ?? 0) - (order.get(b.sceneId) ?? 0))
	},

	/** Inserts, or replaces the bookmark with the same id. */
	async putBookmark(ctx: Ctx, b: Bookmark): Promise<void> {
		if (
			typeof b !== 'object' ||
			b === null ||
			typeof b.id !== 'string' ||
			b.id === '' ||
			typeof b.sceneId !== 'string' ||
			!Number.isSafeInteger(b.offset) ||
			b.offset < 0 ||
			typeof b.label !== 'string' ||
			b.label.length > MAX_LABEL ||
			!Number.isFinite(b.createdAt)
		) {
			throw failure('invalid', 'the bookmark is not valid')
		}
		await ctx.db.transaction(async () => {
			const kind = (await ctx.db.all('SELECT kind FROM node WHERE id = ?', [b.sceneId]))[0]?.[0]
			if (kind === undefined) throw failure('not-found', `no scene ${b.sceneId}`)
			if (kind !== 'scene') throw failure('invalid', `${b.sceneId} is not a scene`)
			await ctx.db.run(
				`INSERT INTO bookmark (id, scene_id, offset, label, created_at) VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT(id) DO UPDATE SET scene_id = excluded.scene_id, offset = excluded.offset,
				   label = excluded.label, created_at = excluded.created_at`,
				[b.id, b.sceneId, b.offset, b.label, Math.trunc(b.createdAt)],
			)
			await ctx.markChanged()
		})
	},

	async deleteBookmark(ctx: Ctx, id: string): Promise<void> {
		await ctx.db.transaction(async () => {
			// Nothing to delete is no change to the project.
			if ((await num(ctx.db, 'SELECT count(*) FROM bookmark WHERE id = ?', [id])) === 0) return
			await ctx.db.run('DELETE FROM bookmark WHERE id = ?', [id])
			await ctx.markChanged()
		})
	},
}
