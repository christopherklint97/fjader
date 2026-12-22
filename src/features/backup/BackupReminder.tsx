// The backup reminder in the project (docs/specs/13-backup.md, "Reminder"): shown when backupDue
// holds, as a polite live region that never takes focus. Dismissing hides it until the next day.
import { useState, useSyncExternalStore } from 'react'
import { t } from '../../i18n'
import { useProject } from '../../project'
import { startBackup } from './flow'
import { backupDue, daysAgo, localDay } from './reminder'
import { useBackupStatus } from './status'
import './backup.css'

const DISMISSED = 'fjader:backup-reminder-dismissed:'

function dismissedOn(projectId: string): string | null {
	try {
		return localStorage.getItem(DISMISSED + projectId)
	} catch {
		return null
	}
}

function dismiss(projectId: string, day: string): void {
	try {
		localStorage.setItem(DISMISSED + projectId, day)
	} catch {
		// Without storage the notice is hidden for this visit only.
	}
}

export function reminderText(lastBackupAt: number | null, now: number): string {
	if (lastBackupAt === null) return t('backup.never')
	const days = daysAgo(lastBackupAt, now)
	return t('backup.last', {
		ago:
			days === 0
				? t('backup.ago.today')
				: days === 1
					? t('backup.ago.yesterday')
					: t('backup.ago.days', { days }),
	})
}

export function BackupReminder() {
	const project = useProject()
	const projectId = project.store.meta().projectId
	const status = useBackupStatus(project)
	const words = useSyncExternalStore(
		project.store.subscribe,
		() => project.store.totalWords(),
		() => project.store.totalWords(),
	)
	const now = Date.now()
	const today = localDay(now)
	const [dismissed, setDismissed] = useState(() => dismissedOn(projectId))
	const due = backupDue(status, words, now) && dismissed !== today

	return (
		<div className="fj-backup-reminder" role="status" aria-live="polite">
			{due ? (
				<>
					<p className="fj-backup-reminder__text">{reminderText(status.lastBackupAt, now)}</p>
					<button
						type="button"
						className="fj-button fj-button--primary"
						onClick={() => void startBackup(project)}
					>
						{t('backup.menu')}
					</button>
					<button
						type="button"
						className="fj-button fj-button--quiet"
						onClick={() => {
							dismiss(projectId, today)
							setDismissed(today)
						}}
					>
						{t('backup.dismiss')}
					</button>
				</>
			) : null}
		</div>
	)
}
