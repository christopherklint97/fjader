// "Import" in the library (docs/specs/15-import.md): choose a file, check the split, create a
// project from it.
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../i18n'
import type { ProjectId } from '../../model/types'
import { ImportDialog } from './ImportDialog'
import { pickFile } from './pick'

export function ImportEntry({ onCreated }: { onCreated: (id: ProjectId) => void }) {
	const [file, setFile] = useState<File | null>(null)
	return (
		<>
			<button
				type="button"
				className="fj-button"
				onClick={() => {
					void pickFile().then((picked) => picked && setFile(picked))
				}}
			>
				{t('import.button')}
			</button>
			{file
				? createPortal(
						<ImportDialog
							file={file}
							mode={{ kind: 'new' }}
							onClose={() => setFile(null)}
							onCreated={(id) => {
								setFile(null)
								onCreated(id)
							}}
						/>,
						document.body,
					)
				: null}
		</>
	)
}
