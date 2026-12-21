// Document handlers (architecture.md section 6.3): loading scenes and the two notifications of
// the write path.
import type { SceneId } from '../../../model/types'
import type { StoredDoc } from '../../protocol'
import { compactScene } from '../compact'
import { type Ctx, ownBuffer, WithTransfer } from '../context'
import { failure } from '../errors'

export const docHandlers = {
	/** Each scene's stored state, its logged updates in order and its highest sequence number.
	 * Does not compact. Updates still queued for these scenes are committed first. */
	async openDocs(ctx: Ctx, sceneIds: SceneId[]): Promise<WithTransfer<StoredDoc[]>> {
		if (!Array.isArray(sceneIds)) throw failure('invalid', 'sceneIds is not an array')
		if (sceneIds.some((id) => ctx.queue.has(id))) {
			try {
				await ctx.queue.commit()
			} catch {
				// Reported as write-error; the updates stay queued, and the main thread holds them.
			}
		}
		const docs: StoredDoc[] = []
		const transfer: ArrayBuffer[] = []
		for (const sceneId of sceneIds) {
			const stored = await ctx.db.all('SELECT seq, state FROM doc_state WHERE scene_id = ?', [
				sceneId,
			])
			const row = stored[0]
			if (!row) throw failure('not-found', `no scene ${sceneId}`)
			const state = ownBuffer(row[1] as Uint8Array)
			let lastSeq = Number(row[0])
			const updates: Uint8Array[] = []
			for (const update of await ctx.db.all(
				'SELECT seq, bytes FROM doc_update WHERE scene_id = ? ORDER BY seq',
				[sceneId],
			)) {
				const bytes = ownBuffer(update[1] as Uint8Array)
				updates.push(bytes)
				transfer.push(bytes.buffer)
				lastSeq = Math.max(lastSeq, Number(update[0]))
			}
			transfer.push(state.buffer)
			docs.push({ sceneId, state, updates, lastSeq })
		}
		for (const sceneId of sceneIds) ctx.queue.opened(sceneId)
		return new WithTransfer(docs, transfer)
	},
}

/** appendUpdate: queued, committed by the write path. */
export function appendUpdate(ctx: Ctx, sceneId: SceneId, seq: number, bytes: Uint8Array): void {
	ctx.queue.add(sceneId, seq, bytes)
}

/** closeDoc: commits the scene's queued updates if any, then compacts it. */
export async function closeDoc(ctx: Ctx, sceneId: SceneId): Promise<void> {
	ctx.queue.closed(sceneId)
	if (ctx.queue.has(sceneId)) await ctx.queue.commit()
	await compactScene(ctx, sceneId)
}
