// Hands a file to the writer: the share sheet on a touch device that can share files, a
// download everywhere else. Backup and export use it.
import { isTouch } from './env'

export async function saveFile(name: string, bytes: Uint8Array, mime: string): Promise<void> {
	const file = new File([bytes as Uint8Array<ArrayBuffer>], name, { type: mime })
	if (
		isTouch() &&
		typeof navigator.canShare === 'function' &&
		navigator.canShare({ files: [file] })
	) {
		await navigator.share({ files: [file] })
		return
	}
	const url = URL.createObjectURL(file)
	try {
		const link = document.createElement('a')
		link.href = url
		link.download = name
		link.style.display = 'none'
		document.body.append(link)
		link.click()
		link.remove()
	} finally {
		// Some browsers start the download only after the click handler returns.
		setTimeout(() => URL.revokeObjectURL(url), 60_000)
	}
}
