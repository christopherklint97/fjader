import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import type { SceneId } from '../model/types'
import { memoryProject, setText, textOf, tick, typeAtEnd } from './test-helpers'
import type { Project } from './types'
import { createUndoCoordinator } from './undo'

async function threeScenes() {
	const setup = await memoryProject()
	const { project, first } = setup
	const b = await project.store.createScene(null, first)
	const c = await project.store.createScene(null, b.id)
	return { ...setup, a: first, b: b.id, c: c.id }
}

async function texts(project: Project, ids: SceneId[]): Promise<string[]> {
	return Promise.all(ids.map((id) => textOf(project, id)))
}

describe('undo across scenes', () => {
	test('typing in A, then B, then A within 500 ms gives three steps, undone newest first', async () => {
		const { project, a, b } = await threeScenes()
		const { undo } = project
		await typeAtEnd(project, a, 'one')
		await typeAtEnd(project, b, 'two')
		await typeAtEnd(project, a, ' three')
		expect(await texts(project, [a, b])).toEqual(['one three', 'two'])

		expect(await undo.undo()).toEqual({ sceneId: a, offset: 3 })
		expect(await texts(project, [a, b])).toEqual(['one', 'two'])
		expect(await undo.undo()).toEqual({ sceneId: b, offset: 0 })
		expect(await texts(project, [a, b])).toEqual(['one', ''])
		expect(await undo.undo()).toEqual({ sceneId: a, offset: 0 })
		expect(await texts(project, [a, b])).toEqual(['', ''])
		expect(undo.canUndo()).toBe(false)
		expect(await undo.undo()).toBeNull()

		expect(await undo.redo()).toEqual({ sceneId: a, offset: 0 })
		expect(await undo.redo()).toEqual({ sceneId: b, offset: 0 })
		expect(await undo.redo()).toEqual({ sceneId: a, offset: 3 })
		expect(await texts(project, [a, b])).toEqual(['one three', 'two'])
		expect(undo.canRedo()).toBe(false)

		await undo.undo()
		await undo.undo()
		expect(undo.canRedo()).toBe(true)
		await typeAtEnd(project, b, 'new')
		expect(undo.canRedo()).toBe(false)
		expect(await undo.redo()).toBeNull()
		expect(await texts(project, [a, b])).toEqual(['one', 'new'])
	})

	test('changes in one scene less than 500 ms apart are one step', async () => {
		const { project, a } = await threeScenes()
		await typeAtEnd(project, a, 'one')
		await typeAtEnd(project, a, ' two')
		await project.undo.undo()
		expect(await textOf(project, a)).toBe('')
		expect(project.undo.canUndo()).toBe(false)
	})

	test('a group over three scenes, one loaded inside it, is one step; typing before and after are separate', async () => {
		const { project, a, b, c } = await threeScenes()
		const { undo, scenes } = project
		expect(scenes.has(c)).toBe(false)
		await typeAtEnd(project, a, 'before')
		await undo.group(async () => {
			await typeAtEnd(project, a, '+A')
			await typeAtEnd(project, b, '+B')
			expect(scenes.has(c)).toBe(false)
			await typeAtEnd(project, c, '+C')
		})
		await typeAtEnd(project, a, ' after')
		expect(await texts(project, [a, b, c])).toEqual(['before+A after', '+B', '+C'])

		await undo.undo()
		expect(await texts(project, [a, b, c])).toEqual(['before+A', '+B', '+C'])
		await undo.undo()
		expect(await texts(project, [a, b, c])).toEqual(['before', '', ''])
		await undo.undo()
		expect(await texts(project, [a, b, c])).toEqual(['', '', ''])
		expect(undo.canUndo()).toBe(false)

		await undo.redo()
		await undo.redo()
		expect(await texts(project, [a, b, c])).toEqual(['before+A', '+B', '+C'])
	})

	test('a nested group joins the outer one, and a rejected group still closes', async () => {
		const { project, a, b } = await threeScenes()
		const { undo } = project
		await expect(
			undo.group(async () => {
				await typeAtEnd(project, a, 'x')
				await undo.group(async () => typeAtEnd(project, b, 'y'))
				throw new Error('stop')
			}),
		).rejects.toThrow('stop')
		await typeAtEnd(project, a, 'z')
		await undo.undo()
		expect(await texts(project, [a, b])).toEqual(['x', 'y'])
		await undo.undo()
		expect(await texts(project, [a, b])).toEqual(['', ''])
	})

	test('groups that overlap in time are one step, and undo waits for them to end', async () => {
		const { project, a, b, c } = await threeScenes()
		const { undo } = project
		let release: () => void = () => {}
		const held = new Promise<void>((resolve) => {
			release = resolve
		})
		const first = undo.group(async () => {
			await typeAtEnd(project, a, 'x')
			await held
			await typeAtEnd(project, c, 'z')
		})
		const second = undo.group(async () => typeAtEnd(project, b, 'y'))
		await second
		let undone = false
		const undoing = undo.undo().then(() => {
			undone = true
		})
		await tick(10)
		expect(undone).toBe(false)
		release()
		await Promise.all([first, undoing])
		expect(await texts(project, [a, b, c])).toEqual(['', '', ''])
		expect(undo.canUndo()).toBe(false)
	})

	test("a manager's own undo and redo (the binding's command) add no entries", () => {
		const doc = new Y.Doc()
		const text = doc.getText('t')
		const manager = new Y.UndoManager(text, { trackedOrigins: new Set(['edit']) })
		const undo = createUndoCoordinator({ textOf: () => text.toString(), orderOf: () => 0 })
		const id = 'scene' as SceneId
		undo.attach(id, manager)
		doc.transact(() => text.insert(0, 'abc'), 'edit')
		expect(undo.canUndo()).toBe(true)
		let changes = 0
		undo.subscribe(() => changes++)
		manager.undo()
		manager.redo()
		manager.undo()
		expect(text.toString()).toBe('')
		expect(changes).toBe(0)
		expect(undo.canRedo()).toBe(false)
	})
})

describe('structure commands reset the history they touch', () => {
	test('after a split, undo does not bring back the moved text or an edit made before it', async () => {
		const { project, a, c } = await threeScenes()
		const { undo } = project
		await typeAtEnd(project, c, 'uninvolved')
		await setText(project, a, 'Hello world')
		const created = await project.store.splitScene({ sceneId: a, offset: 5 })
		expect(await texts(project, [a, created])).toEqual(['Hello', ' world'])
		// The edit in A is gone from the history; C's step is untouched.
		expect(undo.canUndo()).toBe(true)
		await undo.undo()
		expect(await texts(project, [a, created, c])).toEqual(['Hello', ' world', ''])
		expect(undo.canUndo()).toBe(false)
	})

	test("an entry naming the split scene and another is removed whole, with the other scene's history", async () => {
		const { project, a, b, c } = await threeScenes()
		const { undo } = project
		await typeAtEnd(project, b, 'b alone')
		await typeAtEnd(project, c, 'uninvolved')
		await undo.group(async () => {
			await typeAtEnd(project, a, 'Hello world')
			await typeAtEnd(project, b, ' shared')
		})
		await project.store.splitScene({ sceneId: a, offset: 5 })
		// B's own step and the shared step are gone; C's step remains.
		await undo.undo()
		expect(await texts(project, [b, c])).toEqual(['b alone shared', ''])
		expect(undo.canUndo()).toBe(false)
	})

	test('the same holds for a merge', async () => {
		const { project, a, b, c } = await threeScenes()
		const { undo } = project
		await typeAtEnd(project, c, 'uninvolved')
		await typeAtEnd(project, a, 'first')
		await typeAtEnd(project, b, 'second')
		await project.store.mergeWithPrevious(b)
		expect(await textOf(project, a)).toBe('first\nsecond')
		await undo.undo()
		expect(await texts(project, [a, c])).toEqual(['first\nsecond', ''])
		expect(undo.canUndo()).toBe(false)
	})

	test('the same holds for trashing a scene, and for a folder with scenes below it', async () => {
		const { project, a, b, c } = await threeScenes()
		const { undo, store } = project
		const folder = await store.createFolder(null, c, 'Part')
		const inner = await store.createScene(folder.id, null)
		await typeAtEnd(project, c, 'uninvolved')
		await undo.group(async () => {
			await typeAtEnd(project, a, 'shared a')
			await typeAtEnd(project, b, 'shared b')
		})
		await typeAtEnd(project, inner.id, 'inner')
		await store.trash(b)
		await store.trash(folder.id)
		await undo.undo()
		expect(await texts(project, [a, b, c, inner.id])).toEqual(['shared a', 'shared b', '', 'inner'])
		expect(undo.canUndo()).toBe(false)
	})
})
