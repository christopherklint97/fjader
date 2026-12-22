// Main-thread functions on the list of projects that need no worker (architecture.md section
// 6.1): they read each project's info.json and never open a database.
import type { ProjectId, ProjectInfo } from '../model/types'
import { clientLockName, StorageRequestError } from './client'

const LOCK_PREFIX = 'fjader:project:'

function unavailable(): StorageRequestError {
	return new StorageRequestError({ code: 'unavailable', message: 'this browser offers no OPFS' })
}

async function opfsRoot(): Promise<FileSystemDirectoryHandle> {
	if (typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') {
		throw unavailable()
	}
	try {
		return await navigator.storage.getDirectory()
	} catch {
		throw unavailable()
	}
}

/** fjader/projects, or null when no project was ever stored. */
async function projectsDir(
	root: FileSystemDirectoryHandle,
): Promise<FileSystemDirectoryHandle | null> {
	try {
		return await (await root.getDirectoryHandle('fjader')).getDirectoryHandle('projects')
	} catch {
		return null
	}
}

/** A project whose info.json cannot be read is still listed, so that it is never lost from view. */
function placeholder(id: ProjectId): ProjectInfo {
	return { id, title: '', words: 0, bytes: 0, updatedAt: 0, schemaVersion: 0, lastBackupAt: null }
}

async function readInfo(dir: FileSystemDirectoryHandle, id: ProjectId): Promise<ProjectInfo> {
	try {
		const file = await (await dir.getFileHandle('info.json')).getFile()
		const info = JSON.parse(await file.text()) as Partial<ProjectInfo>
		return {
			id,
			title: typeof info.title === 'string' ? info.title : '',
			words: Number(info.words) || 0,
			bytes: Number(info.bytes) || 0,
			updatedAt: Number(info.updatedAt) || 0,
			schemaVersion: Number(info.schemaVersion) || 0,
			lastBackupAt:
				typeof info.lastBackupAt === 'number' && Number.isFinite(info.lastBackupAt)
					? info.lastBackupAt
					: null,
		}
	} catch {
		return placeholder(id)
	}
}

/** Every stored project from its info.json, most recently changed first. */
export async function listProjects(): Promise<ProjectInfo[]> {
	const projects = await projectsDir(await opfsRoot())
	if (!projects) return []
	const list: ProjectInfo[] = []
	// entries() is async-iterable in every supported browser; the DOM types lag behind.
	const entries = (
		projects as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
	).entries()
	for await (const [name, handle] of entries) {
		if (handle.kind !== 'directory') continue
		list.push(await readInfo(handle as FileSystemDirectoryHandle, name))
	}
	return list.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title))
}

/** Deletes a project for good. Rejects with `io` when the project is open in any tab. */
export async function deleteProject(id: ProjectId): Promise<void> {
	const root = await opfsRoot()
	const remove = async () => {
		const projects = await projectsDir(root)
		try {
			await projects?.removeEntry(id, { recursive: true })
		} catch (error) {
			if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
				throw new StorageRequestError({ code: 'io', message: String(error) })
			}
		}
	}
	// Both locks: the client lock covers the moment a restart hands the project's lock from one
	// worker to the next.
	const ifFree = (name: string, fn: () => Promise<boolean>) =>
		navigator.locks.request(name, { mode: 'exclusive', ifAvailable: true }, (lock) =>
			lock ? fn() : false,
		)
	const done = await ifFree(clientLockName(id), () =>
		ifFree(`${LOCK_PREFIX}${id}`, async () => {
			await remove()
			return true
		}),
	)
	if (!done) {
		throw new StorageRequestError({ code: 'io', message: 'the project is open in another tab' })
	}
}

export function newProjectId(): ProjectId {
	return crypto.randomUUID()
}
