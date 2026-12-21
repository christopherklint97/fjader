// Snapshot handlers. Stubs until package 11 (docs/specs/11-snapshots.md) replaces them.
import type { SceneId } from '../../../model/types'
import type { Ctx } from '../context'
import { notImplemented } from './stub'

export const snapshotHandlers = {
	createSnapshot: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('createSnapshot'),
	listSnapshots: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('listSnapshots'),
	getSnapshot: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('getSnapshot'),
	renameSnapshot: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('renameSnapshot'),
	deleteSnapshot: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('deleteSnapshot'),
}

/** Called by the write path inside the batch transaction, before a scene's first update after
 * it was opened is stored (architecture.md section 4.6). Package 11 takes the automatic
 * snapshot here; until then it does nothing. */
export async function beforeFirstUpdate(_ctx: Ctx, _sceneId: SceneId): Promise<void> {}
