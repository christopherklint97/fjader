// "Export backup", from the project menu or the reminder: export, hand the file over, record it.
// Where the file goes through the share sheet, which opens only from a fresh tap, an export that
// has outlived the tap is held as "ready" until the writer taps "Share file" (BackupMenuItems.tsx
// shows that step).
import { useSyncExternalStore } from 'react'
import { t } from '../../i18n'
import { isTouch } from '../../platform/env'
import { saveFile } from '../../platform/save-file'
import type { Project } from '../../project'
import { dismissToast, showToast } from '../../ui/toasts'
import { deliverBackup, type PreparedBackup, prepareBackup, type SaveFile } from './run-backup'
import { backupStatusOf } from './status'

type Source = Pick<Project, 'storage' | 'store' | 'scenes'>

export interface FlowOptions {
	save?: SaveFile
	/** True when handing the file over now needs a fresh tap. */
	needsTap?: () => boolean
}

/** True when a share sheet would not open now: it opens only while the tap that started it
 * still counts, and some work has run since. */
export function needsFreshTap(): boolean {
	if (!isTouch() || typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') {
		return false
	}
	const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } })
		.userActivation
	return activation?.isActive !== true
}

let ready: { project: Source; backup: PreparedBackup } | null = null
const running = new WeakSet<object>()
const listeners = new Set<() => void>()

function setReady(next: typeof ready): void {
	ready = next
	for (const listener of [...listeners]) listener()
}

function subscribeReady(listener: () => void): () => void {
	listeners.add(listener)
	return () => listeners.delete(listener)
}

/** The backup waiting for "Share file", if any. */
export function readyBackup(): PreparedBackup | null {
	return ready?.backup ?? null
}

/** The backup waiting for "Share file", for this project, or null. */
export function useReadyBackup(project: Source): PreparedBackup | null {
	const current = useSyncExternalStore(
		subscribeReady,
		() => ready,
		() => ready,
	)
	return current && current.project.storage === project.storage ? current.backup : null
}

/** Drops the backup waiting for "Share file"; with a project, only if it is that project's
 * (when the project closes, its bytes are not kept). */
export function dropReadyBackup(project?: Source): void {
	if (!ready || (project && ready.project.storage !== project.storage)) return
	setReady(null)
}

function failed(error: unknown): void {
	showToast(
		t('backup.failed', { message: error instanceof Error ? error.message : String(error) }),
		0,
	)
}

/** Hands a prepared backup over and records it; reports the outcome in a toast. */
export async function finishBackup(
	project: Source,
	backup: PreparedBackup,
	options: FlowOptions = {},
): Promise<'saved' | 'cancelled' | 'unrecorded'> {
	setReady(null)
	try {
		const result = await deliverBackup(project.storage, backup, options.save ?? saveFile)
		if (result === 'saved') showToast(t('backup.done', { name: backup.name }))
		if (result === 'unrecorded') showToast(t('backup.unrecorded', { name: backup.name }), 0)
		return result
	} finally {
		await backupStatusOf(project).refresh()
	}
}

/** Runs "Export backup". Resolves with what happened; failures are shown, not thrown. */
export async function startBackup(
	project: Source,
	options: FlowOptions = {},
): Promise<'saved' | 'cancelled' | 'unrecorded' | 'ready' | 'busy' | 'failed'> {
	if (running.has(project.storage)) return 'busy'
	running.add(project.storage)
	const progress = showToast(t('backup.exporting'), 0)
	try {
		const backup = await prepareBackup(project.storage, project.store.meta().title)
		dismissToast(progress)
		if ((options.needsTap ?? needsFreshTap)()) {
			setReady({ project, backup })
			return 'ready'
		}
		return await finishBackup(project, backup, options)
	} catch (error) {
		failed(error)
		return 'failed'
	} finally {
		dismissToast(progress)
		running.delete(project.storage)
	}
}

/** "Share file" on a ready backup. */
export function shareReadyBackup(project: Source, backup: PreparedBackup): void {
	finishBackup(project, backup).catch(failed)
}
