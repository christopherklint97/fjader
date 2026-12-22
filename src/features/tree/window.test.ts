import { describe, expect, test } from 'bun:test'
import { type Slice, slices, VIRTUAL_FROM } from './window'

const drawn = (all: Slice[]) => all.flatMap((s) => ('index' in s ? [s.index] : []))
const height = (all: Slice[]) => all.reduce((sum, s) => sum + ('gap' in s ? s.gap : 1), 0)

describe('slices', () => {
	test('a short tree is drawn whole', () => {
		expect(drawn(slices(VIRTUAL_FROM, 0, 5, []))).toHaveLength(VIRTUAL_FROM)
	})

	test('a long tree draws the range and the pinned rows, and keeps its height', () => {
		const all = slices(500, 100, 102, [3, 400, -1, 900])
		expect(drawn(all)).toEqual([3, 100, 101, 102, 400])
		expect(height(all)).toBe(500)
		expect(all[0]).toEqual({ gap: 3, after: 0 })
		expect(all.at(-1)).toEqual({ gap: 99, after: 401 })
	})
})
