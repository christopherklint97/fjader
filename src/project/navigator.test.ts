import { describe, expect, test } from 'bun:test'
import type { Position } from '../model/types'
import { createNavigator, HISTORY_LIMIT } from './navigator'
import { tick } from './test-helpers'

const at = (offset: number): Position => ({ sceneId: 's', offset })

describe('Navigator', () => {
	test('subscribe is called when a report moves to another scene, not within one', () => {
		const nav = createNavigator({ initial: at(0), save: async () => {} })
		let calls = 0
		nav.subscribe(() => calls++)
		nav.report('pane', at(5))
		expect(calls).toBe(0)
		nav.report('pane', { sceneId: 'other', offset: 0 })
		expect(calls).toBe(1)
		nav.report('pane', { sceneId: 'other', offset: 9 })
		expect(calls).toBe(1)
		nav.destroy()
	})

	test('goTo records the position being left; back and forward walk the history', () => {
		const nav = createNavigator({ initial: at(0), save: async () => {} })
		const went: number[] = []
		nav.onGo((pos) => went.push(pos.offset))
		nav.goTo(at(10))
		nav.report('pane', at(12))
		nav.goTo(at(20))
		expect(nav.canGoBack()).toBe(true)
		nav.back()
		expect(nav.current()).toEqual(at(12))
		nav.back()
		expect(nav.current()).toEqual(at(0))
		expect(nav.canGoBack()).toBe(false)
		nav.forward()
		nav.forward()
		expect(nav.current()).toEqual(at(20))
		expect(nav.canGoForward()).toBe(false)
		expect(went).toEqual([10, 20, 12, 0, 12, 20])
		nav.back()
		nav.goTo(at(30))
		expect(nav.canGoForward()).toBe(false)
		nav.destroy()
	})

	test('subscribers hear of report() only when the position moves to another scene', () => {
		const nav = createNavigator({ initial: { sceneId: 'a', offset: 0 }, save: async () => {} })
		let calls = 0
		nav.subscribe(() => calls++)
		nav.report('pane', { sceneId: 'a', offset: 5 })
		expect(calls).toBe(0)
		nav.report('pane', { sceneId: 'b', offset: 0 })
		expect(calls).toBe(1)
		nav.destroy()
	})

	test('the history keeps 50 entries', () => {
		const nav = createNavigator({ initial: null, save: async () => {} })
		for (let i = 0; i <= HISTORY_LIMIT + 10; i++) nav.goTo(at(i))
		let steps = 0
		while (nav.canGoBack()) {
			nav.back()
			steps++
		}
		expect(steps).toBe(HISTORY_LIMIT)
		let forward = 0
		while (nav.canGoForward()) {
			nav.forward()
			forward++
		}
		expect(forward).toBe(HISTORY_LIMIT)
		expect(nav.current()).toEqual(at(HISTORY_LIMIT + 10))
		steps = 0
		while (nav.canGoBack()) {
			nav.back()
			steps++
		}
		expect(steps).toBe(HISTORY_LIMIT)
		nav.destroy()
	})

	test('the position is saved after it has been still for the delay, and on flush', async () => {
		const saved: Position[] = []
		const nav = createNavigator({
			initial: at(0),
			save: async (pos) => {
				saved.push(pos)
			},
			saveDelayMs: 30,
		})
		nav.report('pane', at(1))
		nav.report('pane', at(2))
		await tick(10)
		expect(saved).toEqual([])
		await tick(40)
		expect(saved).toEqual([at(2)])
		nav.report('pane', at(3))
		await nav.flush()
		expect(saved).toEqual([at(2), at(3)])
		await nav.flush()
		expect(saved).toHaveLength(2)
		nav.destroy()
	})

	test('sync() calls the panes that registered, until they unregister', () => {
		const nav = createNavigator({ initial: at(0), save: async () => {} })
		let calls = 0
		const off = nav.onSync(() => {
			calls++
			nav.report('pane', at(5))
		})
		nav.sync()
		expect(calls).toBe(1)
		expect(nav.current()).toEqual(at(5))
		off()
		nav.sync()
		expect(calls).toBe(1)
		nav.destroy()
	})
})
