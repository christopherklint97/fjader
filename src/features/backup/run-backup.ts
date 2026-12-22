// The backup export in the order docs/specs/13-backup.md requires: exportBackup, then saveFile,
// then markBackedUp only after saveFile has resolved. A cancelled share sheet or a failed save
// stamps nothing, so the reminder stays.
import type { StorageClient } from '../../storage/protocol'
import { localDay } from './reminder'

/** The backup file's media type: the file is the project's SQLite database. */
export const BACKUP_MIME = 'application/vnd.sqlite3'

export type SaveFile = (name: string, bytes: Uint8Array, mime: string) => Promise<void>

export interface PreparedBackup {
	name: string
	bytes: Uint8Array
	exportedAt: number
	token: number
}

/** `<project title> <date>.fjader`, without characters that file systems refuse. */
export function backupFileName(title: string, exportedAt: number): string {
	const base = [...title]
		.filter((c) => c.charCodeAt(0) >= 32 && !'\\/:*?"<>|'.includes(c))
		.join('')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+/, '')
	return `${base || 'Project'} ${localDay(exportedAt)}.fjader`
}

/** Step one: the stamped copy of the database from the storage worker. */
export async function prepareBackup(
	storage: StorageClient,
	title: string,
): Promise<PreparedBackup> {
	const backup = await storage.exportBackup()
	return {
		name: backupFileName(title, backup.exportedAt),
		bytes: backup.bytes,
		exportedAt: backup.exportedAt,
		token: backup.token,
	}
}

export function isAbort(error: unknown): boolean {
	return error instanceof DOMException && error.name === 'AbortError'
}

/** Step two: hands the file over and, once that has resolved, records the backup. Resolves
 * 'cancelled' when the writer dismissed the share sheet; rejects when saving or recording
 * failed. */
export async function deliverBackup(
	storage: StorageClient,
	backup: PreparedBackup,
	save: SaveFile,
): Promise<'saved' | 'cancelled' | 'unrecorded'> {
	try {
		await save(backup.name, backup.bytes, BACKUP_MIME)
	} catch (error) {
		if (isAbort(error)) return 'cancelled'
		throw error
	}
	try {
		await storage.markBackedUp({ exportedAt: backup.exportedAt, token: backup.token })
	} catch {
		// The file is saved; only its date is not recorded, so the reminder may come back early.
		return 'unrecorded'
	}
	return 'saved'
}
