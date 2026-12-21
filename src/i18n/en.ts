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
} as const

export type MessageKey = keyof typeof en
