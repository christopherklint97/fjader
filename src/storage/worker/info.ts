// info.json (architecture.md section 6.1): what the library shows of a project without opening
// its database. Rewritten when the project is opened, renamed, flushed on hide, and closed.
import type { ProjectId, ProjectInfo } from '../../model/types'
import { manuscriptWords } from './compact'
import { type Db, num, scalar } from './db'
import type { WorkerEnv } from './env'
import { schemaVersion } from './migrate'

export const INFO_FILE = 'info.json'

/** The database's size: page count times page size. */
export async function databaseBytes(db: Db): Promise<number> {
	return (await num(db, 'PRAGMA page_count')) * (await num(db, 'PRAGMA page_size'))
}

export async function readInfo(env: WorkerEnv, projectId: ProjectId): Promise<ProjectInfo | null> {
	try {
		const bytes = await env.readFile(projectId, INFO_FILE)
		return bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as ProjectInfo) : null
	} catch {
		return null
	}
}

function lastBackup(value: unknown): number | null {
	const n = Number(value)
	return value === null || value === undefined || !Number.isFinite(n) ? null : n
}

export async function projectInfo(
	db: Db,
	projectId: ProjectId,
	updatedAt: number,
): Promise<ProjectInfo> {
	return {
		id: projectId,
		title: String((await scalar(db, "SELECT value FROM meta WHERE key = 'title'")) ?? ''),
		words: await manuscriptWords(db),
		bytes: await databaseBytes(db),
		updatedAt,
		schemaVersion: await schemaVersion(db),
		lastBackupAt: lastBackup(
			await scalar(db, "SELECT value FROM meta WHERE key = 'last_backup_at'"),
		),
	}
}

export async function writeInfo(env: WorkerEnv, info: ProjectInfo): Promise<void> {
	await env.writeFile(info.id, INFO_FILE, new TextEncoder().encode(`${JSON.stringify(info)}\n`))
}
