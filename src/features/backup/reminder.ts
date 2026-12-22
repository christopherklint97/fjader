// When to remind the writer to export a backup (docs/specs/13-backup.md, "Reminder"), and how
// long ago the last one was. Pure functions; BackupReminder.tsx shows the notice.
import type { ProjectMeta } from '../../model/types'

const DAY_MS = 24 * 60 * 60 * 1000
/** A project with changes is due a backup once its last one is older than this. */
export const REMIND_AFTER_MS = 7 * DAY_MS
/** A project never backed up is due one once it has more words than this. */
export const NEVER_BACKED_UP_WORDS = 1000

/** True when the project has changes that are in no backup, and its last backup is more than
 * seven days old, or it has never had one and holds more than 1,000 words. */
export function backupDue(
	meta: Pick<ProjectMeta, 'lastBackupAt' | 'changedSinceBackup'>,
	totalWords: number,
	now: number,
): boolean {
	if (!meta.changedSinceBackup) return false
	if (meta.lastBackupAt === null) return totalWords > NEVER_BACKED_UP_WORDS
	return now - meta.lastBackupAt > REMIND_AFTER_MS
}

/** The local calendar day of a time, YYYY-MM-DD. */
export function localDay(ms: number): string {
	const d = new Date(ms)
	const pad = (n: number) => String(n).padStart(2, '0')
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Whole local calendar days from `then` to `now` (0 on the same day). */
export function daysAgo(then: number, now: number): number {
	const start = new Date(then)
	const end = new Date(now)
	const a = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())
	const b = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate())
	return Math.max(0, Math.round((b - a) / DAY_MS))
}
