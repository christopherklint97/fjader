// Builds the DOCX file off the main thread. Started for one export; the main thread terminates
// it to cancel. Receives an ExportRequest and answers with the file's bytes.
import { buildDocx, type ExportRequest } from './shunn'

export type WorkerAnswer = { ok: true; bytes: Uint8Array } | { ok: false; message: string }

self.onmessage = async (event: MessageEvent<ExportRequest>) => {
	try {
		const bytes = await buildDocx(event.data)
		const answer: WorkerAnswer = { ok: true, bytes }
		;(self as unknown as Worker).postMessage(answer, [bytes.buffer])
	} catch (error) {
		const answer: WorkerAnswer = { ok: false, message: String(error) }
		;(self as unknown as Worker).postMessage(answer)
	}
}
