// Checks a DOCX before `mammoth` reads it (docs/specs/15-import.md, "What is kept"; the size caps
// are this package's own). A DOCX is a ZIP file, and a small one can hold gigabytes: JSZip, inside
// mammoth, inflates an entry fully before it compares the size it got with the size the file
// declares. So every part mammoth may read is first inflated here, as a stream that stops at a
// cap. Mammoth is then given not the original file but a rebuilt one, holding only the parts
// inflated here; every other part (images, any part with an unexpected name) is emptied. So what
// the check saw is exactly what mammoth reads, whatever the original's directory or offsets say.
// The same pass counts the tracked changes in the main document.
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
	entryBytes: 64 * 2 ** 20,
	totalBytes: 128 * 2 ** 20,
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
	/** A stored (uncompressed) ZIP of the checked parts, to give to mammoth instead of the file. */
	bytes: Uint8Array
}

let crcTable: Uint32Array | undefined
function crc32(parts: Uint8Array[]): number {
	if (!crcTable) {
		crcTable = new Uint32Array(256)
		for (let n = 0; n < 256; n++) {
			let c = n
			for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
			crcTable[n] = c >>> 0
		}
	}
	let crc = 0xffffffff
	for (const part of parts) {
		for (let i = 0; i < part.length; i++)
			crc = (crcTable[(crc ^ (part[i] as number)) & 0xff] as number) ^ (crc >>> 8)
	}
	return (crc ^ 0xffffffff) >>> 0
}

/** Writes a ZIP whose entries are stored, not compressed. */
function writeZip(files: { name: string; chunks: Uint8Array[]; size: number }[]): Uint8Array {
	const encoder = new TextEncoder()
	const names = files.map((file) => encoder.encode(file.name))
	let size = 22
	files.forEach((file, i) => {
		size += 30 + 46 + 2 * (names[i] as Uint8Array).length + file.size
	})
	const out = new Uint8Array(size)
	const view = new DataView(out.buffer)
	let at = 0
	const directory: { offset: number; crc: number }[] = []
	files.forEach((file, i) => {
		const name = names[i] as Uint8Array
		const crc = crc32(file.chunks)
		directory.push({ offset: at, crc })
		view.setUint32(at, 0x04034b50, true)
		view.setUint16(at + 4, 20, true)
		view.setUint16(at + 6, 0x0800, true)
		view.setUint32(at + 14, crc, true)
		view.setUint32(at + 18, file.size, true)
		view.setUint32(at + 22, file.size, true)
		view.setUint16(at + 26, name.length, true)
		out.set(name, at + 30)
		at += 30 + name.length
		for (const chunk of file.chunks) {
			out.set(chunk, at)
			at += chunk.length
		}
	})
	const start = at
	files.forEach((file, i) => {
		const name = names[i] as Uint8Array
		const entry = directory[i] as { offset: number; crc: number }
		view.setUint32(at, 0x02014b50, true)
		view.setUint16(at + 4, 20, true)
		view.setUint16(at + 6, 20, true)
		view.setUint16(at + 8, 0x0800, true)
		view.setUint32(at + 16, entry.crc, true)
		view.setUint32(at + 20, file.size, true)
		view.setUint32(at + 24, file.size, true)
		view.setUint16(at + 28, name.length, true)
		view.setUint32(at + 42, entry.offset, true)
		out.set(name, at + 46)
		at += 46 + name.length
	})
	view.setUint32(at, 0x06054b50, true)
	view.setUint16(at + 8, files.length, true)
	view.setUint16(at + 10, files.length, true)
	view.setUint32(at + 12, at - start, true)
	view.setUint32(at + 16, start, true)
	return out.subarray(0, at + 22)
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
	const seen = new Set<string>()
	const files: { name: string; chunks: Uint8Array[]; size: number }[] = []
	for (const entry of entries) {
		if (entry.flags & 1) throw new ImportError('unreadable', 'encrypted')
		if (seen.has(entry.name)) throw new ImportError('unreadable', `duplicate ${entry.name}`)
		seen.add(entry.name)
		if (!READ.test(entry.name)) {
			files.push({ name: entry.name, chunks: [], size: 0 })
			continue
		}
		const chunks: Uint8Array[] = []
		const main = entry.name === 'word/document.xml'
		const decoder = new TextDecoder()
		let tail = ''
		const size = await inflate(
			stored(bytes, entry),
			entry.method,
			Math.min(limits.entryBytes, limits.totalBytes - total),
			(chunk) => {
				chunks.push(chunk.slice())
				if (!main) return
				const text = tail + decoder.decode(chunk, { stream: true })
				trackedChanges += text.match(/<w:(?:ins|del)[ >]/g)?.length ?? 0
				tail = text.slice(-8) // a tag cut by the chunk's end; "<w:ins " is 7 characters
				if (tail.length) trackedChanges -= tail.match(/<w:(?:ins|del)[ >]/g)?.length ?? 0
			},
		)
		if (size !== entry.size) throw new ImportError('unreadable', `entry ${entry.name} size`)
		total += size
		files.push({ name: entry.name, chunks, size })
	}
	return { trackedChanges, bytes: writeZip(files) }
}
