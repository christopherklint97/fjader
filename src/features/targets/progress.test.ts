// The indicator's texts, announcements and target parsing (docs/specs/12-word-targets.md).
import { describe, expect, test } from 'bun:test'
import {
	createAnnouncer,
	fraction,
	type ProgressState,
	parseTarget,
	selectedText,
	wordsText,
} from './progress'

const base: ProgressState = {
	total: 400,
	targetWords: 1000,
	today: 0,
	targetDaily: 100,
	day: '2026-06-01',
}

describe('texts', () => {
	test('counts, selections and the bar share', () => {
		expect(wordsText(1)).toBe('1 word')
		expect(wordsText(42300)).toBe(`${(42300).toLocaleString()} words`)
		expect(selectedText(25)).toBe('25 words selected')
		expect(selectedText(1)).toBe('1 word selected')
		expect(fraction(400, 1000)).toBe(0.4)
		expect(fraction(-20, 1000)).toBe(0)
		expect(fraction(1200, 1000)).toBe(1)
	})
})

describe('createAnnouncer', () => {
	test('announces reaching each target once, the daily one once per day', () => {
		const a = createAnnouncer()
		expect(a.next(base)).toBeNull()
		expect(a.next({ ...base, total: 999, today: 99 })).toBeNull()
		expect(a.next({ ...base, total: 1000, today: 100 })).toBe(
			`Manuscript target reached: ${(1000).toLocaleString()} words. Daily target reached: 100 words today.`,
		)
		// Dipping below and crossing again says nothing more that day.
		expect(a.next({ ...base, total: 990, today: 90 })).toBeNull()
		expect(a.next({ ...base, total: 1010, today: 110 })).toBeNull()
		// The next day starts again from zero; reaching the daily target is announced again.
		const day2 = { ...base, total: 1010, today: 0, day: '2026-06-02' }
		expect(a.next(day2)).toBeNull()
		expect(a.next({ ...day2, today: 100 })).toBe('Daily target reached: 100 words today.')
		// A new, higher manuscript target is announced when it is reached.
		expect(a.next({ ...day2, today: 100, targetWords: 1020 })).toBeNull()
		expect(a.next({ ...day2, total: 1020, today: 110, targetWords: 1020 })).toBe(
			`Manuscript target reached: ${(1020).toLocaleString()} words.`,
		)
	})

	test('a target already reached at open, or set below the count, is not announced', () => {
		const a = createAnnouncer()
		expect(a.next({ ...base, total: 2000, today: 500 })).toBeNull()
		expect(a.next({ ...base, total: 2001, today: 501 })).toBeNull()
		expect(a.next({ ...base, total: 2001, today: 501, targetWords: 1500, targetDaily: 50 })).toBe(
			null,
		)
		// Today's count arriving from storage is not a crossing.
		const b = createAnnouncer()
		expect(b.next({ ...base, today: null })).toBeNull()
		expect(b.next({ ...base, today: 300 })).toBeNull()
	})
})

describe('parseTarget', () => {
	test('reads whole numbers with group separators; empty clears; anything else is invalid', () => {
		expect(parseTarget('')).toBeNull()
		expect(parseTarget('  ')).toBeNull()
		expect(parseTarget('1000')).toBe(1000)
		expect(parseTarget('90,000')).toBe(90000)
		expect(parseTarget('90.000')).toBe(90000)
		expect(parseTarget('90 000')).toBe(90000)
		expect(parseTarget('1,000,000')).toBe(1000000)
		for (const bad of ['0', '-5', '1.5', '12,34', 'abc', '1e3', '99999999999']) {
			expect([bad, parseTarget(bad)]).toEqual([bad, undefined])
		}
	})
})
