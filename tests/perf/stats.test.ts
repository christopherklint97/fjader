import { expect, test } from 'bun:test'
import { median, percentile } from './stats'

test('median', () => {
	expect(median([5, 1, 3])).toBe(3)
	expect(median([4, 1, 3, 2])).toBe(2.5)
	expect(() => median([])).toThrow()
})

test('percentile by nearest rank', () => {
	const samples = Array.from({ length: 300 }, (_, i) => i + 1)
	expect(percentile(samples, 95)).toBe(285)
	expect(percentile(samples, 99)).toBe(297)
	expect(percentile(samples, 100)).toBe(300)
	expect(percentile(samples, 0)).toBe(1)
	expect(percentile([7], 50)).toBe(7)
	expect(() => percentile(samples, 101)).toThrow()
})
