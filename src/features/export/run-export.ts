// Runs one export: reads the manuscript, builds the file in a worker and returns the bytes.
// Aborting the signal stops the work and terminates the worker.

import type { ManuscriptInfo } from '../../model/types'
import type { WorkerAnswer } from './docx.worker'
import { type Manuscript, type ManuscriptSource, readManuscript } from './manuscript'
import type { ExportRequest } from './shunn'

export type ExportPhase = { phase: 'reading'; done: number; total: number } | { phase: 'building' }

/** The file name for a project title: characters that file systems refuse are dropped. */
export function exportFileName(title: string): string {
	const base = [...title]
		.filter((c) => c.charCodeAt(0) >= 32 && !'\\/:*?"<>|'.includes(c))
		.join('')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+/, '')
	return `${base || 'Manuscript'}.docx`
}

function build(request: ExportRequest, signal: AbortSignal): Promise<Uint8Array> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted()
		const worker = new Worker(new URL('./docx.worker.ts', import.meta.url), { type: 'module' })
		const onAbort = () => {
			worker.terminate()
			reject(signal.reason)
		}
		signal.addEventListener('abort', onAbort, { once: true })
		const finish = () => {
			signal.removeEventListener('abort', onAbort)
			worker.terminate()
		}
		worker.onmessage = (event: MessageEvent<WorkerAnswer>) => {
			finish()
			if (event.data.ok) resolve(event.data.bytes)
			else reject(new Error(event.data.message))
		}
		worker.onmessageerror = () => {
			finish()
			reject(new Error('the export worker sent an answer that could not be read'))
		}
		worker.onerror = (event) => {
			finish()
			reject(new Error(event.message || 'the export worker failed'))
		}
		worker.postMessage(request)
	})
}

export async function exportDocx(
	source: ManuscriptSource,
	info: ManuscriptInfo,
	onPhase: (phase: ExportPhase) => void,
	signal: AbortSignal,
): Promise<Uint8Array> {
	const meta = source.store.meta()
	const manuscript: Manuscript = await readManuscript(
		source,
		(done, total) => onPhase({ phase: 'reading', done, total }),
		signal,
	)
	onPhase({ phase: 'building' })
	return build({ manuscript, info, title: meta.title, lang: meta.lang }, signal)
}
