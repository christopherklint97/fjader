// Criterion 3 of docs/specs/10-navigation.md: the empty query lists the most recently visited.
import { describe, expect, test } from 'bun:test'
import { createNavigator } from '../../project/navigator'
import { createRecent, recentScenes } from './recent'

describe('recent scenes', () => {
	test('newest first, each scene once, capped', () => {
		const recent = createRecent(3)
		for (const id of ['a', 'b', 'c', 'a', 'd']) recent.visit(id)
		expect(recent.list()).toEqual(['d', 'a', 'c'])
	})

	test('3: follows goTo, back, and a caret moving into another scene', () => {
		const nav = createNavigator({ initial: { sceneId: 'a', offset: 0 }, save: async () => {} })
		const recent = recentScenes(nav)
		expect(recent.list()).toEqual(['a'])
		nav.goTo({ sceneId: 'b', offset: 0 })
		nav.report('pane', { sceneId: 'b', offset: 4 })
		nav.report('pane', { sceneId: 'c', offset: 1 })
		nav.goTo({ sceneId: 'd', offset: 0 })
		expect(recent.list()).toEqual(['d', 'c', 'b', 'a'])
		nav.back()
		expect(recent.list()).toEqual(['c', 'd', 'b', 'a'])
		expect(recentScenes(nav)).toBe(recent)
		nav.destroy()
	})
})
