// Asks the writer for a file. The input is made when it is needed, so that the library keeps one
// file input in the page (the one of "Restore from backup").
export const IMPORT_ACCEPT =
	'.docx,.md,.markdown,.txt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/markdown,text/plain'

/** Opens the system file picker; call it from a tap or click. Resolves with null when the writer
 * cancels. */
export function pickFile(accept: string = IMPORT_ACCEPT): Promise<File | null> {
	return new Promise((resolve) => {
		const input = document.createElement('input')
		input.type = 'file'
		input.accept = accept
		input.hidden = true
		const done = (file: File | null) => {
			input.remove()
			resolve(file)
		}
		input.addEventListener('change', () => done(input.files?.[0] ?? null))
		input.addEventListener('cancel', () => done(null))
		document.body.append(input)
		input.click()
	})
}
