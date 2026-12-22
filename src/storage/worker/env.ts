// What the storage worker needs from its surroundings. entry.ts builds it from OPFS, Web Locks
// and sqlite.ts; unit tests build it over Bun's SQLite and the file system (testing/node-env.ts).
import type { ProjectId } from '../../model/types'
import type { Db } from './db'

export interface WorkerEnv {
	/** OPFS is present and usable. */
	available(): Promise<boolean>
	/** Takes the project's exclusive lock (section 6.2), calling onWaiting first when another
	 * holder has it. Resolves with the function that releases it. */
	lock(projectId: ProjectId, onWaiting: () => void): Promise<() => void>
	/** The project's database exists. */
	exists(projectId: ProjectId): Promise<boolean>
	/** Opens the project's database, creating the file and directories when missing. No pragmas
	 * are applied. */
	openDatabase(projectId: ProjectId): Promise<Db>
	/** Stores bytes as the project's database file. */
	importDatabase(projectId: ProjectId, bytes: Uint8Array): Promise<void>
	/** Releases the storage layer's hold on the project's files; the Db is closed first. */
	release(projectId: ProjectId): Promise<void>
	/** Removes the project's directory; the Db is closed first. */
	removeProject(projectId: ProjectId): Promise<void>
	writeFile(projectId: ProjectId, name: string, data: Uint8Array): Promise<void>
	readFile(projectId: ProjectId, name: string): Promise<Uint8Array | null>
	/** The project's database file and its write-ahead log, as stored, without opening the
	 * database; null when the project has no database file. The caller holds the project's lock
	 * and calls release afterwards. */
	readDatabaseFiles(
		projectId: ProjectId,
	): Promise<{ main: Uint8Array; wal: Uint8Array | null } | null>
	/** A database held only in memory, from a database file's bytes (the backup export stamps
	 * its copy in one, package 13). */
	openInMemory(bytes: Uint8Array): Promise<Db>
	now(): number
}

export function lockName(projectId: ProjectId): string {
	return `fjader:project:${projectId}`
}

/** The local calendar day of a time, YYYY-MM-DD. */
export function localDay(ms: number): string {
	const d = new Date(ms)
	const pad = (n: number) => String(n).padStart(2, '0')
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
