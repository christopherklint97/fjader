import { describe, expect, test } from 'bun:test'
import { compareKeys, keyBetween, keysBetween } from './order'
import { random } from './test-docs'

describe('order keys', () => {
	test('keyBetween stays strictly between its arguments over 10,000 random insertions', () => {
		const rnd = random(42)
		const keys: string[] = [keyBetween(null, null)]
		let hot = 0 // a place that receives repeated insertions
		for (let i = 0; i < 10_000; i++) {
			const index = i % 3 === 0 ? hot : Math.floor(rnd() * (keys.length + 1))
			const before = keys[index - 1] ?? null
			const after = keys[index] ?? null
			const key = keyBetween(before, after)
			if (before !== null) expect(compareKeys(before, key)).toBe(-1)
			if (after !== null) expect(compareKeys(key, after)).toBe(-1)
			keys.splice(index, 0, key)
			if (i % 3 === 0) hot = Math.min(index + (i % 2), keys.length)
		}
		const sorted = [...keys].sort(compareKeys)
		expect(sorted).toEqual(keys)
		expect(new Set(keys).size).toBe(keys.length)
	})

	test('repeated insertion at the start, the end and one gap', () => {
		let first = keyBetween(null, null)
		let last = first
		const a = keyBetween(null, null)
		let b = keyBetween(a, null)
		for (let i = 0; i < 1000; i++) {
			const earlier = keyBetween(null, first)
			expect(compareKeys(earlier, first)).toBe(-1)
			first = earlier
			const later = keyBetween(last, null)
			expect(compareKeys(last, later)).toBe(-1)
			last = later
			const middle = keyBetween(a, b)
			expect(compareKeys(a, middle)).toBe(-1)
			expect(compareKeys(middle, b)).toBe(-1)
			b = middle
		}
	})

	test('keysBetween returns count ascending keys strictly between', () => {
		const a = keyBetween(null, null)
		const b = keyBetween(a, null)
		const keys = keysBetween(a, b, 50)
		expect(keys.length).toBe(50)
		for (const [i, key] of keys.entries()) {
			expect(compareKeys(i === 0 ? a : (keys[i - 1] as string), key)).toBe(-1)
		}
		expect(compareKeys(keys[49] as string, b)).toBe(-1)
		expect(keysBetween(null, null, 0)).toEqual([])
	})
})
