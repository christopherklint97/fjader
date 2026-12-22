// "Download the project file" on the screens of a project that does not open (`corrupt`,
// `migration-failed`, `newer-schema`; architecture.md section 12): the database file as it is,
// read without opening or migrating it.
import type { ProjectId } from '../../model/types'
import { saveFile } from '../../platform/save-file'
import { createStorageClient } from '../../storage/client'
import { listProjects } from '../../storage/library'
import type { StorageClient } from '../../storage/protocol'
import { BACKUP_MIME, backupFileName, type SaveFile } from './run-backup'

export interface ProjectFile {
	name: string
	bytes: Uint8Array
}

/** Reads the project's file and names it after the project. */
export async function readProjectFile(
	projectId: ProjectId,
	client: StorageClient = createStorageClient(),
): Promise<ProjectFile> {
	const bytes = await client.projectFile(projectId)
	let title = ''
	try {
		title = (await listProjects()).find((p) => p.id === projectId)?.title ?? ''
	} catch {
		// The file is named after the id then.
	}
	return { name: backupFileName(title || projectId, Date.now()), bytes }
}

/** Hands the file over: the share sheet or a download. */
export function saveProjectFile(file: ProjectFile, save: SaveFile = saveFile): Promise<void> {
	return save(file.name, file.bytes, BACKUP_MIME)
}
