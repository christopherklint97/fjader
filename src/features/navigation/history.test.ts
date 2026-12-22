// Criteria 7 and 8 of docs/specs/10-navigation.md, on the real Navigator: only going somewhere
// records a position; typing and scrolling (reports of the caret) do not.
import { describe, expect, test } from 'bun:test'
import { createNavigator } from '../../project/navigator'

const at = (sceneId: string, offset = 0) => ({ sceneId, offset })

describe('history through the navigator', () => {
	test('7: tree to A, quick open to B, back to where the caret was in A, forward to B', () => {
		const nav = createNavigator({ initial: at('start'), save: async () => {} })
		nav.goTo(at('A'))
		nav.report('pane', at('A', 42)) // the writer clicked into A
		nav.goTo(at('B'), { focus: true })
		expect(nav.canGoForward()).toBe(false)
		nav.back()
		expect(nav.current()).toEqual(at('A', 42))
		expect(nav.canGoForward()).toBe(true)
		nav.forward()
		expect(nav.current()).toEqual(at('B'))
		nav.destroy()
	})

	test('7: back is disabled with no earlier position', () => {
		const nav = createNavigator({ initial: at('start'), save: async () => {} })
		expect(nav.canGoBack()).toBe(false)
		nav.goTo(at('A'))
		expect(nav.canGoBack()).toBe(true)
		nav.back()
		expect(nav.canGoBack()).toBe(false)
		nav.destroy()
	})

	test('8: caret reports between two navigations add no entry', () => {
		const nav = createNavigator({ initial: at('start'), save: async () => {} })
		nav.goTo(at('A'))
		for (let i = 1; i <= 20; i++) nav.report('pane', at('A', i * 3))
		nav.report('pane', at('other', 5)) // scrolling the caret into another scene
		nav.goTo(at('B'))
		nav.back()
		expect(nav.current()).toEqual(at('other', 5))
		nav.back()
		expect(nav.current()).toEqual(at('start'))
		expect(nav.canGoBack()).toBe(false)
		nav.destroy()
	})
})
