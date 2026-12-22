// "Download the project file" on the screens of a project that does not open (`corrupt`,
// `migration-failed`, `newer-schema`; architecture.md section 12): the database file as it is,
// read without opening or migrating it.
import type { ProjectId } from '../../model/types'
import { saveFile } from '../../platform/save-file'
import { createStorageClient } from '../../storage/client'
import { listProjects } from '../../storage/library'
import type { StorageClient } from '../../storage/protocol'
import { BACKUP_MIME, backupFileName, type SaveFile } from './run-backup'

export async function downloadProjectFile(
	projectId: ProjectId,
	options: { save?: SaveFile; client?: StorageClient } = {},
): Promise<void> {
	const client = options.client ?? createStorageClient()
	const bytes = await client.projectFile(projectId)
	let title = ''
	try {
		title = (await listProjects()).find((p) => p.id === projectId)?.title ?? ''
	} catch {
		// The file is named after the id then.
	}
	await (options.save ?? saveFile)(
		backupFileName(title || projectId, Date.now()),
		bytes,
		BACKUP_MIME,
	)
}
