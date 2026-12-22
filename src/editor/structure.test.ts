import { describe, expect, test } from 'bun:test'
import { memoryProject } from '../project/test-helpers'
import { idsToMove, manuscriptItems } from './structure'

/** Applies the moves as the pane does and returns the resulting order. */
function reorder(previous: string[], next: string[], keep?: Set<string>): string[] {
	const move = idsToMove(previous, next, keep)
	const list = previous.filter((id) => next.includes(id))
	let after: string | null = null
	for (let i = next.length - 1; i >= 0; i--) {
		const id = next[i] as string
		if (move.has(id)) {
			const at = list.indexOf(id)
			if (at >= 0) list.splice(at, 1)
			list.splice(after === null ? list.length : list.indexOf(after), 0, id)
		}
		after = id
	}
	return list
}

describe('idsToMove', () => {
	test('nothing moves when the order is the same', () => {
		expect(idsToMove(['a', 'b', 'c'], ['a', 'b', 'c']).size).toBe(0)
	})

	test('one moved item is the only one moved', () => {
		expect([...idsToMove(['a', 'b', 'c', 'd', 'e'], ['a', 'd', 'b', 'c', 'e'])]).toEqual(['d'])
	})

	test('kept ids stay in place when they can, so a focused scene keeps focus', () => {
		// Swapping two items moves one of them; the kept one is not it.
		expect([...idsToMove(['a', 'b'], ['b', 'a'], new Set(['a']))]).toEqual(['b'])
		expect([...idsToMove(['a', 'b'], ['b', 'a'], new Set(['b']))]).toEqual(['a'])
		// d moving to the front would otherwise move only d.
		const move = idsToMove(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c'], new Set(['d']))
		expect(move.has('d')).toBe(false)
		expect(reorder(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c'], new Set(['d']))).toEqual([
			'd',
			'a',
			'b',
			'c',
		])
	})

	test('new items are inserted, removed ones ignored', () => {
		expect([...idsToMove(['a', 'b', 'c'], ['a', 'x', 'c'])]).toEqual(['x'])
	})

	test('the result puts every list in order', () => {
		const cases: [string[], string[]][] = [
			[
				['a', 'b', 'c', 'd'],
				['d', 'c', 'b', 'a'],
			],
			[
				['a', 'b', 'c', 'd', 'e', 'f'],
				['b', 'a', 'f', 'x', 'c', 'e'],
			],
			[[], ['a', 'b']],
			[['a', 'b'], []],
		]
		for (const [previous, next] of cases) expect(reorder(previous, next)).toEqual(next)
	})
})

describe('manuscriptItems', () => {
	test('folders before their contents, with labels from the folder path', async () => {
		const { project, first } = await memoryProject()
		const store = project.store
		await store.update(first, { title: 'Opening' })
		const part = await store.createFolder(null, first, 'Part One')
		const chapter = await store.createFolder(part.id, null, 'Chapter 1')
		const scene = await store.createScene(chapter.id, null, { title: '' })
		const items = manuscriptItems(store)
		expect(items.map((item) => [item.kind, item.title])).toEqual([
			['scene', 'Opening'],
			['folder', 'Part One'],
			['folder', 'Chapter 1'],
			['scene', 'Untitled scene'],
		])
		const last = items[3]
		expect(last?.kind === 'scene' && last.id).toBe(scene.id)
		expect(last?.kind === 'scene' && last.label).toBe(
			'Part One, Chapter 1, Untitled scene, Scene 2 of 2',
		)
		const nested = items[2]
		expect(nested?.kind === 'folder' && nested.depth).toBe(1)
	})

	test('trashed nodes are left out', async () => {
		const { project, first } = await memoryProject()
		const folder = await project.store.createFolder(null, first, 'Gone')
		await project.store.createScene(folder.id, null)
		await project.store.trash(folder.id)
		expect(manuscriptItems(project.store).map((item) => item.id)).toEqual([first])
	})
})
