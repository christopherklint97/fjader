// The open project's backup state, last_backup_at and changed_since_backup, as storage holds it.
// ProjectStore.meta() is read when the project opens and does not follow changed_since_backup,
// which the worker sets with every change; this re-reads the meta from storage shortly after
// the project changes, after a backup, and on `restarted`.
import { useSyncExternalStore } from 'react'
import type { ProjectMeta } from '../../model/types'
import type { Project } from '../../project'

export interface BackupStatus {
	lastBackupAt: number | null
	changedSinceBackup: boolean
}

export interface BackupStatusStore {
	get(): BackupStatus
	subscribe(listener: () => void): () => void
	/** Re-reads the meta from storage now. */
	refresh(): Promise<void>
}

type Source = Pick<Project, 'storage' | 'store' | 'scenes'>

const pick = (meta: ProjectMeta): BackupStatus => ({
	lastBackupAt: meta.lastBackupAt,
	changedSinceBackup: meta.changedSinceBackup,
})

/** Re-reads after this long without a further change. */
export const REFRESH_DELAY_MS = 1000

export function createBackupStatus(project: Source, delayMs = REFRESH_DELAY_MS): BackupStatusStore {
	let status = pick(project.store.meta())
	const listeners = new Set<() => void>()
	let timer: ReturnType<typeof setTimeout> | null = null
	let stop: (() => void)[] = []

	const set = (next: BackupStatus) => {
		if (
			next.lastBackupAt === status.lastBackupAt &&
			next.changedSinceBackup === status.changedSinceBackup
		) {
			return
		}
		status = next
		for (const listener of [...listeners]) listener()
	}
	const refresh = async () => {
		try {
			set(pick(await project.storage.getMeta()))
		} catch {
			// Storage problems have their own notice; the last known state stays.
		}
	}
	const schedule = () => {
		if (timer !== null) clearTimeout(timer)
		timer = setTimeout(() => {
			timer = null
			void refresh()
		}, delayMs)
	}

	return {
		get: () => status,
		refresh,
		subscribe(listener) {
			listeners.add(listener)
			if (listeners.size === 1) {
				stop = [
					project.scenes.onChange(schedule),
					project.store.subscribe(schedule),
					project.storage.on((e) => {
						if (e.type === 'restarted') set(pick(e.meta))
					}),
				]
				void refresh()
			}
			return () => {
				listeners.delete(listener)
				if (listeners.size > 0) return
				for (const fn of stop) fn()
				stop = []
				if (timer !== null) clearTimeout(timer)
				timer = null
			}
		},
	}
}

const stores = new WeakMap<object, BackupStatusStore>()

/** The one status store of an open project. */
export function backupStatusOf(project: Source): BackupStatusStore {
	let store = stores.get(project.storage)
	if (!store) {
		store = createBackupStatus(project)
		stores.set(project.storage, store)
	}
	return store
}

export function useBackupStatus(project: Source): BackupStatus {
	const store = backupStatusOf(project)
	return useSyncExternalStore(store.subscribe, store.get, store.get)
}
