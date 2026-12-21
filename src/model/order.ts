// Order keys (architecture.md section 4.2): fractional-index strings, so a key always fits
// between two neighbours and a move rewrites one row. Keys compare by plain string order.
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing'

/** A key strictly between before and after; null means the start or the end of the list. */
export function keyBetween(before: string | null, after: string | null): string {
	return generateKeyBetween(before, after)
}

/** count keys in ascending order, strictly between before and after. */
export function keysBetween(before: string | null, after: string | null, count: number): string[] {
	return generateNKeysBetween(before, after, count)
}

/** Compares two order keys the way SQLite's default collation does (by code unit). */
export function compareKeys(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0
}
