// The selected word count (docs/specs/12-word-targets.md, criterion 6, the counting part).
import { describe, expect, test } from 'bun:test'
import type { SceneId } from '../../model/types'
import { memoryProject, setText } from '../../project/test-helpers'
import { isEmptySelection, selectionWords } from './selection'

const TWENTY_FIVE = Array.from({ length: 25 }, (_, i) => `w${i + 1}`).join(' ')

async function threeScenes() {
	const { project, first } = await memoryProject()
	const second = (await project.store.createScene(null, first)).id
	const third = (await project.store.createScene(null, second)).id
	await setText(project, first, 'alpha beta gamma', 'delta epsilon')
	await setText(project, second, 'one two three four five six')
	await setText(project, third, 'x y z')
	return { project, scenes: [first, second, third] as SceneId[] }
}

describe('selectionWords', () => {
	test('6: a 25-word passage in one scene is 25 words, in either direction', async () => {
		const { project, first } = await memoryProject()
		await setText(project, first, `Before. ${TWENTY_FIVE} After.`)
		const start = 'Before. '.length
		const end = start + TWENTY_FIVE.length
		const sel = {
			anchor: { sceneId: first, offset: start },
			head: { sceneId: first, offset: end },
		}
		expect(selectionWords(sel, project)).toBe(25)
		expect(selectionWords({ anchor: sel.head, head: sel.anchor }, project)).toBe(25)
		expect(selectionWords({ anchor: sel.anchor, head: sel.anchor }, project)).toBe(0)
		await project.close()
	})

	test('6: a selection across three scenes counts the ends from their text and the middle whole', async () => {
		const { project, scenes } = await threeScenes()
		const [a, b, c] = scenes as [SceneId, SceneId, SceneId]
		// From "gamma" in the first scene ("alpha beta gamma\n\ndelta epsilon") to after "x y".
		const from = { sceneId: a, offset: 'alpha beta '.length }
		const to = { sceneId: c, offset: 'x y'.length }
		expect(selectionWords({ anchor: from, head: to }, project)).toBe(3 + 6 + 2)
		expect(selectionWords({ anchor: to, head: from }, project)).toBe(11)
		// Only the middle scene's statistics are read for it, not its text.
		const read: string[] = []
		const scenesSpy = {
			acquireNow: (id: string) => {
				read.push(id)
				return project.scenes.acquireNow(id)
			},
			release: (id: string) => project.scenes.release(id),
		}
		selectionWords(
			{ anchor: from, head: to },
			{ store: project.store, scenes: scenesSpy, profile: project.profile },
		)
		expect(read.sort()).toEqual([a, c].sort())
		expect(b).toBeDefined()
		await project.close()
	})

	test('an end outside the manuscript gives null; an empty selection is empty', async () => {
		const { project, first } = await memoryProject()
		const inside = { sceneId: first, offset: 0 }
		expect(selectionWords({ anchor: inside, head: { sceneId: 'gone', offset: 0 } }, project)).toBe(
			null,
		)
		expect(isEmptySelection({ anchor: inside, head: inside })).toBe(true)
		expect(isEmptySelection({ anchor: inside, head: { sceneId: first, offset: 1 } })).toBe(false)
		await project.close()
	})
})
