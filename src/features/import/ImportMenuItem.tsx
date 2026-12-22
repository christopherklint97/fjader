// "Import into this project" in the project menu (docs/specs/15-import.md).
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../i18n'
import { useProject } from '../../project'
import { MenuItem } from '../../ui/Menu'
import { ImportDialog } from './ImportDialog'
import { pickFile } from './pick'

export function ImportMenuItem() {
	const project = useProject()
	const [file, setFile] = useState<File | null>(null)
	return (
		<>
			<MenuItem
				onSelect={() => {
					void pickFile().then((picked) => picked && setFile(picked))
				}}
			>
				{t('import.menu')}
			</MenuItem>
			{file
				? createPortal(
						<ImportDialog
							file={file}
							mode={{ kind: 'add', project }}
							onClose={() => setFile(null)}
							onCreated={() => setFile(null)}
						/>,
						document.body,
					)
				: null}
		</>
	)
}
