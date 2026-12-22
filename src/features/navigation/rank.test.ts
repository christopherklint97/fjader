// Criterion 1 and the matching budget of docs/specs/10-navigation.md.
import { describe, expect, test } from 'bun:test'
import { rank } from './rank'

const items = (...titles: string[]) => titles.map((title, i) => ({ id: `i${i}`, title }))

describe('rank', () => {
	test('1: a title start comes before a word start, before letters in order', () => {
		const list = items('The rain', 'Brain storm', 'Rain', 'Ruined air in', 'Zzz')
		// "ra" starts "Rain" and a word of "The rain"; it is only in order in the other two.
		expect(rank('ra', list)).toEqual(['i2', 'i0', 'i1', 'i3'])
	})

	test('1: nothing when the letters do not appear in order', () => {
		expect(rank('nia', items('Rain', 'Air'))).toEqual([])
		expect(rank('xyz', items('Rain'))).toEqual([])
		expect(rank('rainn', items('Rain'))).toEqual([])
	})

	test('ignores case, including letters beyond ASCII', () => {
		expect(rank('ÅNG', items('ångest', 'Vånga'))).toEqual(['i0', 'i1'])
		expect(rank('SCENE', items('scene one'))).toEqual(['i0'])
	})

	test('ties keep the input order; an empty query keeps everything in order', () => {
		const list = items('Beta', 'Alpha', 'Bravo', 'Baker')
		expect(rank('b', list)).toEqual(['i0', 'i2', 'i3'])
		expect(rank('', list)).toEqual(['i0', 'i1', 'i2', 'i3'])
	})

	test('a word start needs a non-letter before it', () => {
		const list = items('Subtle', 'A sub plot', 'Sub')
		expect(rank('sub', list)).toEqual(['i0', 'i2', 'i1'])
	})

	test('750 titles rank within the budget', () => {
		const list = Array.from({ length: 750 }, (_, i) => ({
			id: `s${i}`,
			title: `Chapter ${Math.floor(i / 5) + 1}, scene ${(i % 5) + 1}: the long way round`,
		}))
		rank('chap', list) // warm up
		const start = performance.now()
		for (let i = 0; i < 20; i++) rank('cwr', list)
		// 8 ms per keystroke at 4x slowdown is 2 ms here; leave room for a slow shared host.
		expect((performance.now() - start) / 20).toBeLessThan(2)
	})
})
