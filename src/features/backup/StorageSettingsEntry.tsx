// "Storage settings" on the library screen (docs/specs/13-backup.md); no project is open there.
import { useState } from 'react'
import { t } from '../../i18n'
import { StorageSettings } from './StorageSettings'

export function StorageSettingsEntry() {
	const [open, setOpen] = useState(false)
	return (
		<>
			<button type="button" className="fj-button" onClick={() => setOpen(true)}>
				{t('settings.menu')}
			</button>
			{open ? <StorageSettings onClose={() => setOpen(false)} /> : null}
		</>
	)
}
