// The backup items of the project menu (docs/specs/13-backup.md): "Export backup" and
// "Storage settings", and the "Share file" step where the share sheet needs a fresh tap.
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../i18n'
import { useProject } from '../../project'
import { Dialog } from '../../ui/Dialog'
import { MenuItem } from '../../ui/Menu'
import { dropReadyBackup, shareReadyBackup, startBackup, useReadyBackup } from './flow'
import { StorageSettings } from './StorageSettings'

export function BackupMenuItems() {
	const project = useProject()
	const [settings, setSettings] = useState(false)
	const ready = useReadyBackup(project)
	useEffect(() => () => dropReadyBackup(project), [project])
	return (
		<>
			<MenuItem onSelect={() => void startBackup(project)}>{t('backup.menu')}</MenuItem>
			<MenuItem onSelect={() => setSettings(true)}>{t('settings.menu')}</MenuItem>
			{settings
				? createPortal(
						<StorageSettings project={project} onClose={() => setSettings(false)} />,
						document.body,
					)
				: null}
			{ready
				? createPortal(
						<Dialog open onClose={() => dropReadyBackup()} title={t('backup.readyTitle')}>
							<p>{t('backup.ready')}</p>
							<div className="fj-actions fj-actions--end">
								<button type="button" className="fj-button" onClick={() => dropReadyBackup()}>
									{t('backup.cancel')}
								</button>
								<button
									type="button"
									className="fj-button fj-button--primary"
									data-autofocus
									onClick={() => shareReadyBackup(project, ready)}
								>
									{t('backup.share')}
								</button>
							</div>
						</Dialog>,
						document.body,
					)
				: null}
		</>
	)
}
