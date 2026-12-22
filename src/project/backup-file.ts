// Reads what the library needs from a backup file before handing it to storage: whether it is a
// Fjäder project at all, its schema version and its title. "Restore from backup" names the new
// project "<title> (restored <date>)" through open({ importTitle }), so the title must be known
// before the import (docs/specs/04-project-state.md).
//
// A backup is a SQLite database file (architecture.md section 12). This is a small reader of the
// SQLite file format (https://www.sqlite.org/fileformat2.html): the header, the schema table, and
// the `meta` table's b-tree, with overflow pages. It never writes and never runs SQL; storage
// still checks the whole file when it imports it.
//
// A crafted file must not make it slow: every page is read at most once (b-tree and overflow pages
// alike), cell pointers must lie inside their page, and the payload read in all is at most the
// file's size, which a valid file never exceeds since each byte belongs to at most one cell.

export type BackupProblem = 'not-backup' | 'newer'

export class BackupFileError extends Error {
	readonly problem: BackupProblem
	constructor(problem: BackupProblem, message: string) {
		super(message)
		this.name = 'BackupFileError'
		this.problem = problem
	}
}

export interface BackupInfo {
	title: string
	schemaVersion: number
}

const MAGIC = 'SQLite format 3\u0000'
const FORMAT = 'fjader-project'

type Value = null | number | bigint | string | Uint8Array

function fail(message: string): never {
	throw new BackupFileError('not-backup', message)
}

class Reader {
	readonly view: DataView
	readonly pageSize: number
	readonly usable: number
	readonly pageCount: number
	/** Pages already read as b-tree or overflow pages: a page used twice is damage. */
	private readonly pagesRead = new Set<number>()
	/** Payload bytes read so far. */
	private payloadRead = 0

	constructor(readonly bytes: Uint8Array) {
		if (bytes.length < 100) fail('the file is too short to be a database')
		for (let i = 0; i < MAGIC.length; i++) {
			if (bytes[i] !== MAGIC.charCodeAt(i)) fail('the file is not a SQLite database')
		}
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
		const raw = this.view.getUint16(16)
		this.pageSize = raw === 1 ? 65536 : raw
		if (this.pageSize < 512 || (this.pageSize & (this.pageSize - 1)) !== 0) {
			fail('the database header is damaged')
		}
		this.usable = this.pageSize - (bytes[20] ?? 0)
		// The format's minimum usable size; below it the payload formulas go wrong.
		if (this.usable < 480) fail('the database header is damaged')
		if (this.view.getUint32(56) > 1) fail('the database is not UTF-8')
		this.pageCount = Math.floor(bytes.length / this.pageSize)
		// The page count in the header is valid when the change counter matches the
		// version-valid-for number; a file shorter than that count is truncated.
		const headerCount = this.view.getUint32(28)
		if (this.view.getUint32(24) === this.view.getUint32(92) && headerCount > 0) {
			if (headerCount > this.pageCount) fail('the file is truncated')
		}
		if (bytes.length % this.pageSize !== 0) fail('the file is truncated')
	}

	userVersion(): number {
		return this.view.getInt32(60)
	}

	pageStart(page: number): number {
		if (page < 1 || page > this.pageCount) fail(`page ${page} is outside the file`)
		return (page - 1) * this.pageSize
	}

	u8(at: number): number {
		const value = this.bytes[at]
		if (value === undefined) fail('read past the end of the file')
		return value
	}

	u16(at: number): number {
		if (at + 2 > this.bytes.length) fail('read past the end of the file')
		return this.view.getUint16(at)
	}

	u32(at: number): number {
		if (at + 4 > this.bytes.length) fail('read past the end of the file')
		return this.view.getUint32(at)
	}

	/** A varint at `at`: its value and its length in bytes. */
	varint(at: number): [number, number] {
		let value = 0
		for (let i = 0; i < 9; i++) {
			const byte = this.u8(at + i)
			if (i === 8) return [value * 256 + byte, 9]
			value = value * 128 + (byte & 0x7f)
			if ((byte & 0x80) === 0) return [value, i + 1]
		}
		return [value, 9]
	}

	/** Marks a page as read; a page read twice means a cycle or shared pages. */
	private claim(page: number): number {
		if (this.pagesRead.has(page)) fail(`page ${page} is used twice`)
		this.pagesRead.add(page)
		return this.pageStart(page)
	}

	/** The full payload of a cell whose local part starts at `at`, in a page ending at `end`. */
	payload(at: number, size: number, leafTable: boolean, end: number): Uint8Array {
		this.payloadRead += size
		if (this.payloadRead > this.bytes.length) fail('the cells are larger than the file')
		const u = this.usable
		const max = leafTable ? u - 35 : Math.floor(((u - 12) * 64) / 255) - 23
		if (size <= max) {
			if (at + size > end) fail('a cell runs past its page')
			return this.bytes.subarray(at, at + size)
		}
		const min = Math.floor(((u - 12) * 32) / 255) - 23
		const k = min + ((size - min) % (u - 4))
		const local = k <= max ? k : min
		const out = new Uint8Array(size)
		if (at + local + 4 > end) fail('a cell runs past its page')
		out.set(this.bytes.subarray(at, at + local))
		let filled = local
		let next = this.u32(at + local)
		while (filled < size) {
			if (next === 0) fail('an overflow chain is damaged')
			const start = this.claim(next)
			const take = Math.min(size - filled, u - 4)
			out.set(this.bytes.subarray(start + 4, start + 4 + take), filled)
			filled += take
			next = this.u32(start)
		}
		return out
	}

	/** Every record of the b-tree rooted at `root`, in key order. */
	records(root: number): Value[][] {
		const rows: Value[][] = []
		const visit = (page: number) => {
			const base = this.claim(page)
			const end = base + this.usable
			const header = page === 1 ? base + 100 : base
			const type = this.u8(header)
			const interior = type === 2 || type === 5
			if (![2, 5, 10, 13].includes(type)) fail(`page ${page} is not a b-tree page`)
			const cells = this.u16(header + 3)
			const pointers = header + (interior ? 12 : 8)
			const cellsFrom = pointers + 2 * cells - base
			if (base + cellsFrom > end) fail(`page ${page} lists more cells than fit`)
			const offsets = new Set<number>()
			for (let i = 0; i < cells; i++) {
				const offset = this.u16(pointers + 2 * i)
				if (offset < cellsFrom || offset >= this.usable || offsets.has(offset)) {
					fail(`page ${page} has a damaged cell pointer`)
				}
				offsets.add(offset)
				let at = base + offset
				if (interior) {
					if (at + 4 > end) fail('a cell runs past its page')
					visit(this.u32(at))
					at += 4
					if (type === 5) continue // table interior cells hold only a rowid
				}
				const [size, sizeLength] = this.varint(at)
				at += sizeLength
				if (type === 13) at += this.varint(at)[1] // the rowid
				rows.push(this.record(this.payload(at, size, type === 13, end)))
			}
			if (interior) visit(this.u32(header + 8))
		}
		visit(root)
		return rows
	}

	record(payload: Uint8Array): Value[] {
		const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
		const varint = (at: number): [number, number] => {
			let value = 0
			for (let i = 0; i < 9; i++) {
				const byte = payload[at + i]
				if (byte === undefined) fail('a record is damaged')
				if (i === 8) return [value * 256 + byte, 9]
				value = value * 128 + (byte & 0x7f)
				if ((byte & 0x80) === 0) return [value, i + 1]
			}
			return [value, 9]
		}
		const [headerSize, first] = varint(0)
		const types: number[] = []
		for (let at = first; at < headerSize; ) {
			const [type, length] = varint(at)
			types.push(type)
			at += length
		}
		const values: Value[] = []
		let at = headerSize
		const need = (n: number) => {
			if (at + n > payload.length) fail('a record is damaged')
		}
		for (const type of types) {
			if (type === 0) values.push(null)
			else if (type >= 1 && type <= 6) {
				const n = [0, 1, 2, 3, 4, 6, 8][type] as number
				need(n)
				let value = BigInt(0)
				for (let i = 0; i < n; i++) value = (value << BigInt(8)) | BigInt(payload[at + i] as number)
				if (payload[at] !== undefined && (payload[at] as number) & 0x80) {
					value -= BigInt(1) << BigInt(8 * n)
				}
				values.push(Number.isSafeInteger(Number(value)) ? Number(value) : value)
				at += n
			} else if (type === 7) {
				need(8)
				values.push(view.getFloat64(at))
				at += 8
			} else if (type === 8 || type === 9) values.push(type - 8)
			else if (type >= 12) {
				const n = Math.floor((type - (type % 2 === 0 ? 12 : 13)) / 2)
				need(n)
				const slice = payload.subarray(at, at + n)
				values.push(type % 2 === 0 ? slice : new TextDecoder().decode(slice))
				at += n
			} else fail('a record has a reserved type')
		}
		return values
	}
}

/** Reads a backup file's title and schema version. Throws BackupFileError with `not-backup`
 * for anything that is not a Fjäder project and `newer` for a schema version above
 * knownVersion. */
export function readBackupInfo(bytes: Uint8Array, knownVersion: number): BackupInfo {
	try {
		const reader = new Reader(bytes)
		const schema = reader.records(1)
		const table = schema.find((row) => row[0] === 'table' && row[1] === 'meta')
		const root = table?.[3]
		if (typeof root !== 'number') fail('the database has no meta table')
		const meta = new Map<string, Value>()
		for (const row of reader.records(root)) {
			if (typeof row[0] === 'string') meta.set(row[0], row[1] ?? null)
		}
		if (meta.get('format') !== FORMAT) fail('the database is not a Fjäder project')
		const schemaVersion = reader.userVersion()
		if (schemaVersion > knownVersion) {
			throw new BackupFileError('newer', `schema version ${schemaVersion} is newer than this app`)
		}
		const title = meta.get('title')
		return { title: typeof title === 'string' ? title : '', schemaVersion }
	} catch (error) {
		if (error instanceof BackupFileError) throw error
		throw new BackupFileError('not-backup', `the file cannot be read: ${String(error)}`)
	}
}
