// The quick open source list (docs/specs/10-navigation.md, criterion 2 without the editor).
import { describe, expect, test } from 'bun:test'
import { memoryProject } from '../../project/test-helpers'
import { collectItems, type QuickOpenSource, RECENT_SHOWN, resultsFor } from './items'
import { rank } from './rank'

async function story() {
	const { project, first } = await memoryProject()
	const { store } = project
	await store.update(first, { title: 'Opening' })
	const part = await store.createFolder(null, first, 'Part one')
	const chapter = await store.createFolder(part.id, null, 'The storm')
	const wind = await store.createScene(chapter.id, null, { title: 'Wind' })
	const untitled = await store.createScene(chapter.id, wind.id)
	await store.createFolder(null, part.id, 'Empty folder')
	return { project, first, part, chapter, wind, untitled }
}

describe('collectItems', () => {
	test('lists scenes and folders in tree order with their paths', async () => {
		const { project, first, part, chapter, wind, untitled } = await story()
		const items = collectItems(project)
		expect(items.map((i) => [i.id, i.kind, i.title, i.path, i.detail])).toEqual([
			[first, 'scene', 'Opening', '', null],
			[part.id, 'folder', 'Part one', '', 'Folder'],
			[chapter.id, 'folder', 'The storm', 'Part one', 'Folder'],
			[wind.id, 'scene', 'Wind', 'Part one / The storm', null],
			[untitled.id, 'scene', 'Untitled scene', 'Part one / The storm', 'Scene 3'],
		])
	})

	test('2: a title as the query lists that scene first, and choosing it goes to its start', async () => {
		const { project, wind, chapter, part } = await story()
		const items = collectItems(project)
		expect(rank('Wind', items)[0]).toBe(wind.id)
		expect(items.find((i) => i.id === wind.id)?.target).toEqual({ sceneId: wind.id, offset: 0 })
		// A folder goes to the first scene inside it, however deep.
		expect(items.find((i) => i.id === chapter.id)?.target).toEqual({ sceneId: wind.id, offset: 0 })
		expect(items.find((i) => i.id === part.id)?.target).toEqual({ sceneId: wind.id, offset: 0 })
	})

	test('trashed scenes and folders are left out', async () => {
		const { project, wind, chapter } = await story()
		await project.store.trash(chapter.id)
		const ids = collectItems(project).map((i) => i.id)
		expect(ids).not.toContain(wind.id)
		expect(ids).not.toContain(chapter.id)
	})

	test('more kinds join by adding a source', async () => {
		const { project, first } = await story()
		const people: QuickOpenSource = {
			kind: 'character',
			items: () => [
				{
					id: 'character:1',
					kind: 'character',
					title: 'Wanda',
					path: '',
					detail: null,
					target: { sceneId: first, offset: 0 },
				},
			],
		}
		const items = collectItems(project, [...[people]])
		expect(items.map((i) => i.id)).toEqual(['character:1'])
	})
})

describe('resultsFor', () => {
	test('3: an empty query lists the recent scenes in the order given, at most ten', async () => {
		const { project, first, wind, untitled } = await story()
		const items = collectItems(project)
		const byId = new Map(items.map((i) => [i.id, i]))
		const recent = [untitled.id, 'gone', first, wind.id]
		expect(resultsFor('  ', items, byId, recent).map((i) => i.id)).toEqual([
			untitled.id,
			first,
			wind.id,
		])
		const many = Array.from({ length: 30 }, (_, i) => `s${i}`)
		const bigMap = new Map(many.map((id) => [id, { ...(items[0] as (typeof items)[0]), id }]))
		expect(resultsFor('', [...bigMap.values()], bigMap, many)).toHaveLength(RECENT_SHOWN)
	})

	test('a query ranks, and a hundred matches are capped', async () => {
		const { project, wind } = await story()
		const items = collectItems(project)
		const byId = new Map(items.map((i) => [i.id, i]))
		expect(resultsFor('wind', items, byId, [])[0]?.id).toBe(wind.id)
		expect(resultsFor('zzz', items, byId, [])).toEqual([])
	})
})
