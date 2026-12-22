// The age thinning of snapshots (architecture.md section 4.6; docs/specs/11-snapshots.md,
// criterion 3, the pure part).
import { describe, expect, test } from 'bun:test'
import type { SnapshotKind } from '../../protocol'
import { thin } from './retention'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
// Wednesday 23 December 2026, noon local time.
const NOW = new Date(2026, 11, 23, 12).getTime()
/** Local noon, `days` days before NOW. */
const noon = (days: number) => new Date(2026, 11, 23 - days, 12).getTime()

function snap(id: string, createdAt: number, kind: SnapshotKind = 'auto') {
	return { id, createdAt, kind }
}

describe('thin', () => {
	test('12 automatic snapshots within one hour keep the newest 10', () => {
		const list = Array.from({ length: 12 }, (_, i) => snap(`s${i}`, NOW - i * 5 * 60 * 1000))
		expect(thin(list, NOW).sort()).toEqual(['s10', 's11'])
	})

	test('one a day for 40 days keeps the newest 10, then days back to 30, at most 30', () => {
		const list = Array.from({ length: 40 }, (_, i) => snap(`s${i}`, noon(i)))
		const gone = new Set(thin(list, NOW))
		const kept = list.filter((s) => !gone.has(s.id))
		expect(kept.length).toBe(30)
		expect(kept.map((s) => s.id)).toEqual(list.slice(0, 30).map((s) => s.id))
	})

	test('older than 30 days: the newest of each week', () => {
		// The 10 newest are today's. Then, all older than 30 days: three on Mon 26, Tue 27 and
		// Wed 28 October (one week), and one on Wed 21 October (the week before).
		const recent = Array.from({ length: 10 }, (_, i) => snap(`r${i}`, NOW - i * 1000))
		const old = [
			snap('mon', new Date(2026, 9, 26, 9).getTime()),
			snap('tue', new Date(2026, 9, 27, 12).getTime()),
			snap('wed', new Date(2026, 9, 28, 12).getTime()),
			snap('prev', new Date(2026, 9, 21, 12).getTime()),
		]
		expect(thin([...old, ...recent], NOW).sort()).toEqual(['mon', 'tue'])
	})

	test('within 30 days: the newest of each local day, and a day the newest 10 hold is taken', () => {
		const recent = Array.from({ length: 10 }, (_, i) => snap(`r${i}`, NOW - i * 1000))
		const older = [
			snap('same-day', NOW - 11 * 1000),
			snap('y-late', noon(5) + HOUR),
			snap('y-early', noon(5) - HOUR),
		]
		expect(thin([...recent, ...older], NOW).sort()).toEqual(['same-day', 'y-early'])
	})

	test('manual snapshots are never named, and do not count towards the limits', () => {
		const manual = Array.from({ length: 5 }, (_, i) => snap(`m${i}`, NOW - i * 1000, 'manual'))
		const auto = Array.from({ length: 12 }, (_, i) => snap(`a${i}`, NOW - i * 5 * 60 * 1000))
		const gone = thin([...manual, ...auto], NOW)
		expect(gone.sort()).toEqual(['a10', 'a11'])
		expect(thin(manual, NOW)).toEqual([])
	})

	test('the input order does not matter', () => {
		const list = Array.from({ length: 14 }, (_, i) => snap(`s${i}`, NOW - i * 60 * 1000))
		expect(thin([...list].reverse(), NOW).sort()).toEqual(thin(list, NOW).sort())
	})

	test('a day is one local day, not 24 hours', () => {
		const list = Array.from({ length: 10 }, (_, i) => snap(`r${i}`, NOW - i * 1000))
		// 23:30 and 00:30 either side of local midnight, 5 days ago: two days.
		const late = snap('late', new Date(2026, 11, 17, 23, 30).getTime())
		const early = snap('early', new Date(2026, 11, 18, 0, 30).getTime())
		expect(thin([...list, late, early], NOW)).toEqual([])
		expect(DAY).toBeGreaterThan(0)
	})
})
