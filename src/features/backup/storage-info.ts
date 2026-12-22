// What the storage settings read: sizes as the writer sees them, the browser's persistence
// answer, and the check of a project that is not open here.
import type { ProjectId } from '../../model/types'
import { clientLockName, createStorageClient, StorageRequestError } from '../../storage/client'
import { lockName } from '../../storage/worker/env'

const SIZE = new Intl.NumberFormat('en', { maximumSignificantDigits: 3 })

/** A size in bytes as "812 KB" or "11.2 MB" (three significant digits; 1 MB = 1024 KB). Never
 * navigator.storage.estimate(), which reports a high-water mark (architecture.md section 12). */
export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${SIZE.format(bytes)} B`
	if (bytes < 1024 * 1024) return `${SIZE.format(bytes / 1024)} KB`
	if (bytes < 1024 * 1024 * 1024) return `${SIZE.format(bytes / 1024 / 1024)} MB`
	return `${SIZE.format(bytes / 1024 / 1024 / 1024)} GB`
}

export type Persistence = 'granted' | 'denied' | 'unknown'

function storageManager(): StorageManager | undefined {
	return typeof navigator === 'undefined' ? undefined : navigator.storage
}

export async function persistence(): Promise<Persistence> {
	const storage = storageManager()
	if (typeof storage?.persisted !== 'function') return 'unknown'
	try {
		return (await storage.persisted()) ? 'granted' : 'denied'
	} catch {
		return 'unknown'
	}
}

/** Asks the browser again; some show their own prompt. */
export async function askPersistence(): Promise<Persistence> {
	const storage = storageManager()
	if (typeof storage?.persist !== 'function') return 'unknown'
	try {
		return (await storage.persist()) ? 'granted' : 'denied'
	} catch {
		return 'unknown'
	}
}

/** Thrown when another tab or window has the project. */
export class ProjectInUse extends Error {
	constructor() {
		super('the project is open in another tab or window')
	}
}

async function inUse(id: ProjectId): Promise<boolean> {
	const state = await navigator.locks?.query?.()
	const names = [clientLockName(id), lockName(id)]
	return [...(state?.held ?? []), ...(state?.pending ?? [])].some((lock) =>
		names.includes(lock.name ?? ''),
	)
}

/** `check()` on a project that is not open in this tab: opens it in a client of its own. */
export async function checkStoredProject(id: ProjectId): Promise<{ ok: boolean; detail: string }> {
	if (await inUse(id).catch(() => false)) throw new ProjectInUse()
	const client = createStorageClient()
	try {
		await client.open({ projectId: id })
		return await client.check()
	} catch (error) {
		// A project that does not open has a problem; that is the check's answer.
		if (error instanceof StorageRequestError && error.code !== 'io') {
			return { ok: false, detail: `${error.code}: ${error.message}` }
		}
		throw error
	} finally {
		await client.close().catch(() => {})
	}
}
