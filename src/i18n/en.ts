// Every string the writer sees (architecture.md section 16). Adding a language is adding a file
// with the same keys.
export const en = {
	'app.name': 'Fjäder',
	'app.error.title': 'Something went wrong',
	'app.error.body': 'Your text is saved separately. Reloading usually fixes this.',
	'app.error.reload': 'Reload',
	'library.heading': 'Library',
	'library.empty': 'No projects yet.',
	'project.heading': 'Project',
	'project.loading': 'Opening project {id}…',
	'dialog.close': 'Close',
	'toast.dismiss': 'Dismiss',
	'update.ready': 'A new version is ready',
	'update.now': 'Update now',
	'block.paragraph': 'Paragraph',
	'block.heading1': 'Heading 1',
	'block.heading2': 'Heading 2',
	'block.heading3': 'Heading 3',
	'block.blockquote': 'Block quote',
	'block.scene_break': 'Scene break',
} as const

export type MessageKey = keyof typeof en
