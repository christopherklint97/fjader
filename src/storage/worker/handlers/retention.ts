// Snapshot retention (architecture.md section 4.6). `thin` is the per-scene age rule as a pure
// function; `applyRetention` runs it and the project-wide size cap after an insert.
import type { SceneId, SnapshotId } from '../../../model/types'
import type { SnapshotKind } from '../../protocol'
import { type Db, num } from '../db'

/** The newest snapshots of a scene that are always kept. */
export const KEEP_NEWEST = 10
/** Days over which the newest snapshot of each day is kept; after that, of each week. */
export const DAILY_DAYS = 30
/** No scene keeps more non-manual snapshots than this. */
export const MAX_PER_SCENE = 30
/** The project-wide cap on the stored state of non-manual snapshots. */
export const DEFAULT_CAP_BYTES = 20 * 1024 * 1024

const DAY_MS = 24 * 60 * 60 * 1000

export interface Thinnable {
	id: SnapshotId
	createdAt: number
	kind: SnapshotKind
}

/** The local calendar day of a time as a number of days, and the day number of that week's
 * Monday. */
function dayNumbers(ms: number): { day: number; monday: number } {
	const d = new Date(ms)
	const day = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS)
	// 1970-01-01 was a Thursday, three days after a Monday.
	return { day, monday: day - ((day + 3) % 7) }
}

/** The ids to delete from one scene's snapshots. Manual snapshots are never named. Of the
 * others, newest first: the newest 10 stay; an older one stays when it is the newest of its
 * local day (within 30 days of now) or of its week (before that), the days and weeks of the
 * newest 10 counting as taken; at most 30 stay. */
export function thin(snapshots: readonly Thinnable[], now: number): SnapshotId[] {
	const candidates = snapshots
		.filter((s) => s.kind !== 'manual')
		.sort((a, b) => b.createdAt - a.createdAt)
	const taken = new Set<string>()
	const remove: SnapshotId[] = []
	let kept = 0
	candidates.forEach((snapshot, index) => {
		const { day, monday } = dayNumbers(snapshot.createdAt)
		const recent = now - snapshot.createdAt <= DAILY_DAYS * DAY_MS
		const key = recent ? `d${day}` : `w${monday}`
		let keep: boolean
		if (index < KEEP_NEWEST) keep = true
		else keep = !taken.has(key)
		taken.add(key)
		if (keep && kept < MAX_PER_SCENE) kept++
		else remove.push(snapshot.id)
	})
	return remove
}

/** Runs after every insert, inside its transaction: the age rule for the scene, then the
 * project-wide cap on the bytes of non-manual snapshots, oldest first, never a scene's newest. */
export async function applyRetention(
	db: Db,
	sceneId: SceneId,
	now: number,
	capBytes: number,
): Promise<void> {
	const own = (
		await db.all(
			"SELECT id, created_at, kind FROM snapshot WHERE scene_id = ? AND kind != 'manual'",
			[sceneId],
		)
	).map((r) => ({ id: r[0] as string, createdAt: Number(r[1]), kind: r[2] as SnapshotKind }))
	for (const id of thin(own, now)) await db.run('DELETE FROM snapshot WHERE id = ?', [id])

	// The sum alone is cheap; the rows are read only when the cap is passed.
	let total = await num(db, "SELECT coalesce(sum(bytes), 0) FROM snapshot WHERE kind != 'manual'")
	if (total <= capBytes) return
	const rows = await db.all(
		"SELECT id, scene_id, bytes FROM snapshot WHERE kind != 'manual' ORDER BY created_at, id",
	)
	const newest = new Map<string, string>()
	for (const r of rows) newest.set(r[1] as string, r[0] as string) // later rows are newer
	for (const r of rows) {
		if (total <= capBytes) break
		if (newest.get(r[1] as string) === r[0]) continue
		await db.run('DELETE FROM snapshot WHERE id = ?', [r[0] as string])
		total -= Number(r[2])
	}
}
