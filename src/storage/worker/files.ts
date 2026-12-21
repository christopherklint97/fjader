// The project's own files in OPFS (architecture.md section 6.1), written from the worker with
// synchronous access handles: info.json and pre-migration.fjader. The db/ directory belongs to
// sqlite.ts.
import type { ProjectId } from '../../model/types'

interface SyncHandle {
	truncate(size: number): void
	write(data: Uint8Array, options: { at: number }): number
	flush(): void
	close(): void
}
interface SyncFileHandle {
	createSyncAccessHandle(): Promise<SyncHandle>
}

async function projectsDir(create: boolean): Promise<FileSystemDirectoryHandle> {
	const root = await navigator.storage.getDirectory()
	const app = await root.getDirectoryHandle('fjader', { create })
	return app.getDirectoryHandle('projects', { create })
}

async function projectDir(
	projectId: ProjectId,
	create: boolean,
): Promise<FileSystemDirectoryHandle> {
	return (await projectsDir(create)).getDirectoryHandle(projectId, { create })
}

function isNotFound(error: unknown): boolean {
	return (
		error instanceof DOMException &&
		(error.name === 'NotFoundError' || error.name === 'TypeMismatchError')
	)
}

export async function opfsAvailable(): Promise<boolean> {
	try {
		if (typeof navigator.storage?.getDirectory !== 'function') return false
		await navigator.storage.getDirectory()
		return true
	} catch {
		return false
	}
}

export async function writeFile(
	projectId: ProjectId,
	name: string,
	data: Uint8Array,
): Promise<void> {
	const dir = await projectDir(projectId, true)
	const file = (await dir.getFileHandle(name, { create: true })) as unknown as SyncFileHandle
	const handle = await file.createSyncAccessHandle()
	try {
		await handle.truncate(0)
		await handle.write(data, { at: 0 })
		await handle.flush()
	} finally {
		await handle.close()
	}
}

export async function readFile(projectId: ProjectId, name: string): Promise<Uint8Array | null> {
	try {
		const dir = await projectDir(projectId, false)
		const file = await (await dir.getFileHandle(name)).getFile()
		return new Uint8Array(await file.arrayBuffer())
	} catch (error) {
		if (isNotFound(error)) return null
		throw error
	}
}

export async function removeProject(projectId: ProjectId): Promise<void> {
	try {
		await (await projectsDir(false)).removeEntry(projectId, { recursive: true })
	} catch (error) {
		if (!isNotFound(error)) throw error
	}
}
