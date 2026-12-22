import { describe, expect, test } from 'bun:test'
import { missing, outside, planWindow, slotAt } from './window'

// Twenty slots of 100 px each; the viewport is 200 px high.
const tops = Array.from({ length: 20 }, (_, i) => i * 100)
const topOf = (i: number) => tops[i] as number
const bottomOf = (i: number) => topOf(i) + 100

describe('slotAt', () => {
	test('finds the slot holding a y coordinate', () => {
		expect(slotAt(20, topOf, 0)).toBe(0)
		expect(slotAt(20, topOf, 99)).toBe(0)
		expect(slotAt(20, topOf, 100)).toBe(1)
		expect(slotAt(20, topOf, 1950)).toBe(19)
		expect(slotAt(20, topOf, -50)).toBe(0)
		expect(slotAt(0, topOf, 10)).toBe(-1)
	})
})

describe('planWindow', () => {
	test('visible, two viewports of margin and six of prefetch', () => {
		const plan = planWindow(20, topOf, bottomOf, 800, 200)
		expect(plan.visible).toEqual({ first: 8, last: 9 })
		expect(plan.window).toEqual({ first: 4, last: 13 })
		expect(plan.prefetch).toEqual({ first: 0, last: 19 })
	})

	test('clamps at the ends', () => {
		const plan = planWindow(20, topOf, bottomOf, 0, 200)
		expect(plan.visible).toEqual({ first: 0, last: 1 })
		expect(plan.window).toEqual({ first: 0, last: 5 })
	})

	test('a slot that ends in the gap above an edge (a folder heading) is outside', () => {
		// Slots of 80 px with a 20 px heading after each.
		const short = (i: number) => topOf(i) + 80
		const plan = planWindow(20, topOf, short, 885, 200)
		expect(plan.visible).toEqual({ first: 9, last: 10 })
		expect(planWindow(20, topOf, short, 1485, 200).window).toEqual({ first: 11, last: 19 })
		expect(planWindow(20, topOf, short, 1475, 200).window).toEqual({ first: 10, last: 19 })
	})
})

describe('missing', () => {
	test('visible slots first, then the margin nearest first, below before above', () => {
		const plan = planWindow(20, topOf, bottomOf, 800, 200)
		expect(missing(plan, () => false)).toEqual([8, 9, 10, 7, 11, 6, 12, 5, 13, 4])
		expect(missing(plan, (i) => i !== 11)).toEqual([11])
	})
})

describe('outside', () => {
	test('mounted slots outside the window, except pinned ones', () => {
		const plan = planWindow(20, topOf, bottomOf, 800, 200)
		expect(outside(plan, [0, 5, 9, 15, 19], (i) => i === 19)).toEqual([0, 15])
	})
})
