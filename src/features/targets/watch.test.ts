// The indicator's update rules (docs/specs/12-word-targets.md, "Performance budgets"): at most
// four reads of the total a second, from totalWords() only, and selections counted once stable.
import { describe, expect, test } from 'bun:test'
import type { EditorEvent, ProjectSelection } from '../../editor/types'
import { tick } from '../../project/test-helpers'
import { SELECTION_STABLE_MS, UPDATE_MS, watchSelection, watchTotal } from './watch'

function fakeStore() {
	const listeners = new Set<() => void>()
	let total = 0
	let reads = 0
	return {
		subscribe(listener: () => void) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		totalWords() {
			reads++
			return total
		},
		change(words: number) {
			total = words
			for (const l of listeners) l()
		},
		reads: () => reads,
	}
}

function fakePane() {
	const listeners = new Set<(e: EditorEvent) => void>()
	return {
		subscribe(listener: (e: EditorEvent) => void) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		select(selection: ProjectSelection | null) {
			for (const l of listeners) l({ type: 'selection', selection })
		},
	}
}

const at = (offset: number) => ({ sceneId: 's1', offset })

describe('watchTotal', () => {
	test('reads the total at once, then at most once per interval however often the store changes', async () => {
		expect(UPDATE_MS).toBe(250)
		const store = fakeStore()
		const seen: number[] = []
		const stop = watchTotal(store, (n) => seen.push(n), 40)
		expect(seen).toEqual([0])
		// A change every 5 ms for 200 ms: 40 changes, read at most 200 / 40 + 1 times.
		for (let i = 1; i <= 40; i++) {
			store.change(i)
			await tick(5)
		}
		await tick(60)
		expect(seen.at(-1)).toBe(40)
		expect(store.reads()).toBeLessThanOrEqual(1 + 200 / 40 + 2)
		expect(store.reads()).toBeGreaterThanOrEqual(3)
		stop()
		store.change(99)
		await tick(60)
		expect(seen.at(-1)).toBe(40)
	})
})

describe('watchSelection', () => {
	test('counts a selection only once it has been stable, and clears an empty one at once', async () => {
		expect(SELECTION_STABLE_MS).toBe(200)
		const pane = fakePane()
		const counted: ProjectSelection[] = []
		const seen: (number | null)[] = []
		const stop = watchSelection(
			pane,
			(sel) => {
				counted.push(sel)
				return sel.head.offset - sel.anchor.offset
			},
			(n) => seen.push(n),
			30,
		)
		// A drag: the selection grows every 10 ms; nothing is counted until it stops.
		for (let end = 1; end <= 6; end++) {
			pane.select({ anchor: at(0), head: at(end) })
			await tick(10)
		}
		expect(counted).toHaveLength(0)
		await tick(50)
		expect(counted).toHaveLength(1)
		expect(seen).toEqual([6])
		pane.select({ anchor: at(3), head: at(3) })
		expect(seen).toEqual([6, null])
		// A selection that turns empty before it is stable is never counted.
		pane.select({ anchor: at(0), head: at(4) })
		pane.select(null)
		await tick(50)
		expect(counted).toHaveLength(1)
		expect(seen).toEqual([6, null, null])
		stop()
		pane.select({ anchor: at(0), head: at(2) })
		await tick(50)
		expect(counted).toHaveLength(1)
	})
})
