// Failures inside the storage worker and their StorageError codes (architecture.md section 6.3).
import type { StorageError, StorageErrorCode } from '../protocol'
import { TransactionLost } from './db'

export class StorageFailure extends Error {
	readonly code: StorageErrorCode
	constructor(code: StorageErrorCode, message: string) {
		super(message)
		this.name = 'StorageFailure'
		this.code = code
	}
}

const SQLITE_CORRUPT = 11
const SQLITE_FULL = 13
const SQLITE_NOTADB = 26

/** The SQLite result code of an error from either SQLite build, or null. */
function resultCode(error: unknown): number | null {
	if (typeof error !== 'object' || error === null) return null
	const e = error as { resultCode?: unknown; errno?: unknown }
	if (typeof e.resultCode === 'number') return e.resultCode
	if (typeof e.errno === 'number') return e.errno
	return null
}

/** Maps any thrown value to a StorageError. */
export function toStorageError(error: unknown, fallback: StorageErrorCode = 'io'): StorageError {
	if (error instanceof TransactionLost) return toStorageError(error.cause, fallback)
	if (error instanceof StorageFailure) return { code: error.code, message: error.message }
	const message = error instanceof Error ? error.message : String(error)
	if (typeof error === 'object' && error !== null && 'code' in error) {
		const code = (error as { code: unknown }).code
		if (code === 'corrupt' || code === 'newer-schema') return { code, message } // SceneDocError
	}
	if (error instanceof Error && error.name === 'QuotaExceededError')
		return { code: 'quota', message }
	const rc = resultCode(error)
	if (rc !== null) {
		const primary = rc & 0xff
		if (primary === SQLITE_FULL) return { code: 'quota', message }
		if (primary === SQLITE_CORRUPT || primary === SQLITE_NOTADB) return { code: 'corrupt', message }
	}
	return { code: fallback, message }
}

export function failure(code: StorageErrorCode, message: string): StorageFailure {
	return new StorageFailure(code, message)
}
