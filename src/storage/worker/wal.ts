// The database as SQLite would read it, from its main file and its write-ahead log, without
// opening it (the raw project file of docs/specs/13-backup.md). The project's database runs in
// WAL mode, so after a kill the last committed transactions may be only in the log; a copy of the
// main file alone would lose them. The log format is SQLite's own
// (https://www.sqlite.org/fileformat2.html#walformat): a 32-byte header, then frames of a 24-byte
// header and one page. Only frames up to the last valid commit frame count.

const WAL_HEADER = 32
const FRAME_HEADER = 24
const MAGIC_LE = 0x377f0682
const MAGIC_BE = 0x377f0683

function u32(bytes: Uint8Array, at: number): number {
	return (
		(((bytes[at] as number) << 24) |
			((bytes[at + 1] as number) << 16) |
			((bytes[at + 2] as number) << 8) |
			(bytes[at + 3] as number)) >>>
		0
	)
}

/** SQLite's WAL checksum over `length` bytes from `at` (a multiple of 8), continuing from s. */
function checksum(
	bytes: Uint8Array,
	at: number,
	length: number,
	bigEndian: boolean,
	s: [number, number],
): [number, number] {
	let s0 = s[0]
	let s1 = s[1]
	const view = new DataView(bytes.buffer, bytes.byteOffset + at, length)
	for (let i = 0; i < length; i += 8) {
		s0 = (s0 + view.getUint32(i, !bigEndian) + s1) >>> 0
		s1 = (s1 + view.getUint32(i + 4, !bigEndian) + s0) >>> 0
	}
	return [s0, s1]
}

/** The committed pages of a write-ahead log, by page number, and the database size in pages
 * after its last commit; null when the log holds no committed frame. */
export function committedFrames(
	wal: Uint8Array,
): { pageSize: number; pages: Map<number, Uint8Array>; dbPages: number } | null {
	if (wal.byteLength < WAL_HEADER) return null
	const magic = u32(wal, 0)
	if (magic !== MAGIC_LE && magic !== MAGIC_BE) return null
	const bigEndian = magic === MAGIC_BE
	const pageSize = u32(wal, 8)
	if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) return null
	let sum = checksum(wal, 0, 24, bigEndian, [0, 0])
	if (sum[0] !== u32(wal, 24) || sum[1] !== u32(wal, 28)) return null
	const salt1 = u32(wal, 16)
	const salt2 = u32(wal, 20)

	const pending = new Map<number, Uint8Array>()
	const pages = new Map<number, Uint8Array>()
	let dbPages = 0
	let committed = false
	for (
		let at = WAL_HEADER;
		at + FRAME_HEADER + pageSize <= wal.byteLength;
		at += FRAME_HEADER + pageSize
	) {
		const pgno = u32(wal, at)
		const commitSize = u32(wal, at + 4)
		if (pgno === 0 || u32(wal, at + 8) !== salt1 || u32(wal, at + 12) !== salt2) break
		sum = checksum(wal, at, 8, bigEndian, sum)
		sum = checksum(wal, at + FRAME_HEADER, pageSize, bigEndian, sum)
		if (sum[0] !== u32(wal, at + 16) || sum[1] !== u32(wal, at + 20)) break
		pending.set(pgno, wal.subarray(at + FRAME_HEADER, at + FRAME_HEADER + pageSize))
		if (commitSize !== 0) {
			for (const [n, page] of pending) pages.set(n, page)
			pending.clear()
			dbPages = commitSize
			committed = true
		}
	}
	return committed ? { pageSize, pages, dbPages } : null
}

/** The main file with the log's committed frames applied: the database as SQLite would read
 * it. Returns main unchanged when the log is missing, empty or holds no committed frame. */
export function applyWal(main: Uint8Array, wal: Uint8Array | null): Uint8Array {
	const frames = wal ? committedFrames(wal) : null
	if (!frames) return main
	const { pageSize, pages } = frames
	// A database grows only by pages written to the log, so a size beyond both the main file and
	// the highest logged page is damage; it must not decide how much memory is taken.
	let limit = Math.ceil(main.byteLength / pageSize)
	for (const pgno of pages.keys()) limit = Math.max(limit, pgno)
	const dbPages = Math.min(frames.dbPages, limit)
	const out = new Uint8Array(dbPages * pageSize)
	out.set(main.subarray(0, Math.min(main.byteLength, out.byteLength)))
	for (const [pgno, page] of pages) {
		if (pgno <= dbPages) out.set(page, (pgno - 1) * pageSize)
	}
	return out
}
