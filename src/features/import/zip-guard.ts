// Checks a DOCX before `mammoth` reads it (docs/specs/15-import.md, "What is kept"; the size caps
// are this package's own). A DOCX is a ZIP file, and a small one can hold gigabytes: JSZip, inside
// mammoth, inflates an entry fully before it compares the size it got with the size the file
// declares. So every part mammoth may read is first inflated here, as a stream that stops at a
// cap. Images are not inflated (the import does not read them). The same pass counts the tracked
// changes in the main document.
import { ImportError } from './blocks'

export interface ZipLimits {
	/** Entries in the file. */
	entries: number
	/** Bytes one XML part may inflate to. */
	entryBytes: number
	/** Bytes all XML parts together may inflate to. */
	totalBytes: number
}

export const DEFAULT_LIMITS: ZipLimits = {
	entries: 5_000,
	entryBytes: 128 * 2 ** 20,
	totalBytes: 256 * 2 ** 20,
}

interface Entry {
	name: string
	flags: number
	method: number
	compressed: number
	size: number
	offset: number
}

const u16 = (view: DataView, at: number) => view.getUint16(at, true)
const u32 = (view: DataView, at: number) => view.getUint32(at, true)

function entriesOf(bytes: Uint8Array, limits: ZipLimits): Entry[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	let end = -1
	for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
		if (u32(view, at) === 0x06054b50) {
			end = at
			break
		}
	}
	if (end < 0) throw new ImportError('notDocx', 'not a ZIP file')
	const count = u16(view, end + 10)
	const offset = u32(view, end + 16)
	if (count === 0xffff || offset === 0xffffffff) throw new ImportError('unreadable', 'ZIP64')
	if (count > limits.entries) throw new ImportError('bomb', `${count} entries`)
	const decoder = new TextDecoder()
	const found: Entry[] = []
	let at = offset
	for (let i = 0; i < count; i++) {
		if (at + 46 > bytes.length || u32(view, at) !== 0x02014b50) {
			throw new ImportError('unreadable', 'damaged directory')
		}
		const nameLength = u16(view, at + 28)
		const skip = nameLength + u16(view, at + 30) + u16(view, at + 32)
		if (at + 46 + skip > bytes.length) throw new ImportError('unreadable', 'damaged directory')
		found.push({
			flags: u16(view, at + 8),
			method: u16(view, at + 10),
			compressed: u32(view, at + 20),
			size: u32(view, at + 24),
			offset: u32(view, at + 42),
			name: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
		})
		at += 46 + skip
	}
	return found
}

/** The bytes of an entry as stored (deflated or not). */
function stored(bytes: Uint8Array, entry: Entry): Uint8Array {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	if (entry.offset + 30 > bytes.length || u32(view, entry.offset) !== 0x04034b50) {
		throw new ImportError('unreadable', `damaged entry ${entry.name}`)
	}
	const start = entry.offset + 30 + u16(view, entry.offset + 26) + u16(view, entry.offset + 28)
	if (start + entry.compressed > bytes.length) {
		throw new ImportError('unreadable', `damaged entry ${entry.name}`)
	}
	return bytes.subarray(start, start + entry.compressed)
}

/** Inflates an entry, giving each chunk to `onChunk`, and stops with 'bomb' past `limit` bytes. */
async function inflate(
	data: Uint8Array,
	method: number,
	limit: number,
	onChunk: (chunk: Uint8Array) => void,
): Promise<number> {
	if (method === 0) {
		if (data.length > limit) throw new ImportError('bomb', 'entry too large')
		onChunk(data)
		return data.length
	}
	if (method !== 8) throw new ImportError('unreadable', `compression method ${method}`)
	const copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
	const reader = new Blob([copy])
		.stream()
		.pipeThrough(new DecompressionStream('deflate-raw'))
		.getReader()
	let total = 0
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) return total
			total += value.length
			if (total > limit) throw new ImportError('bomb', 'entry too large')
			onChunk(value)
		}
	} catch (error) {
		await reader.cancel().catch(() => {})
		if (error instanceof ImportError) throw error
		throw new ImportError('unreadable', 'damaged entry')
	}
}

export interface DocxFacts {
	trackedChanges: number
}

const READ = /(?:\.xml|\.rels)$/i

/** Throws ImportError when the file is not a DOCX, or would inflate past the limits. */
export async function checkDocx(
	bytes: Uint8Array,
	limits: ZipLimits = DEFAULT_LIMITS,
): Promise<DocxFacts> {
	const entries = entriesOf(bytes, limits)
	if (!entries.some((entry) => entry.name === 'word/document.xml')) {
		throw new ImportError('notDocx', 'no word/document.xml')
	}
	let total = 0
	let trackedChanges = 0
	for (const entry of entries) {
		if (entry.flags & 1) throw new ImportError('unreadable', 'encrypted')
		if (!READ.test(entry.name)) continue
		const main = entry.name === 'word/document.xml'
		const decoder = new TextDecoder()
		let tail = ''
		const size = await inflate(
			stored(bytes, entry),
			entry.method,
			Math.min(limits.entryBytes, limits.totalBytes - total),
			(chunk) => {
				if (!main) return
				const text = tail + decoder.decode(chunk, { stream: true })
				trackedChanges += text.match(/<w:(?:ins|del)[ >]/g)?.length ?? 0
				tail = text.slice(-8) // a tag cut by the chunk's end; "<w:ins " is 7 characters
				if (tail.length) trackedChanges -= tail.match(/<w:(?:ins|del)[ >]/g)?.length ?? 0
			},
		)
		if (size !== entry.size) throw new ImportError('unreadable', `entry ${entry.name} size`)
		total += size
	}
	return { trackedChanges }
}
