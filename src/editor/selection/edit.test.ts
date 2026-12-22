// Editing a selection that spans scenes (docs/specs/07-cross-scene-editing.md, criteria 7 to 9),
// through the stores of a memory project: no scene is mounted, so every change loads its scene.
import { describe, expect, test } from 'bun:test'
import { Slice } from 'prosemirror-model'
import { Transform } from 'prosemirror-transform'
import * as Y from 'yjs'
import type { SceneId } from '../../model/types'
import { memoryProject, paragraphs, setText, textOf } from '../../project/test-helpers'
import { type EditDeps, EditRefused, type Part, replaceParts, toggleMarkParts } from './edit'

async function threeScenes() {
	const setup = await memoryProject()
	const { project, first } = setup
	await setText(project, first, 'Alpha one', 'Alpha two')
	const second = await project.store.createScene(null, first, { doc: paragraphs('Beta') })
	const third = await project.store.createScene(null, second.id, {
		doc: paragraphs('Gamma one', 'Gamma two'),
	})
	const ids = [first, second.id, third.id] as const
	// From "Alpha t|wo" to "Gamma| one": offsets 10+7 = 17 in the first, 5 in the third.
	const parts: Part[] = [
		{ sceneId: ids[0], part: { from: 17, to: null } },
		{ sceneId: ids[1], part: { from: null, to: null } },
		{ sceneId: ids[2], part: { from: null, to: 5 } },
	]
	const deps = { scenes: project.scenes, undo: project.undo, profile: project.profile }
	const texts = () => Promise.all(ids.map((id) => textOf(project, id)))
	return { project, ids, parts, deps, texts }
}

describe('replaceParts', () => {
	test('typing over three scenes: the first ends with it, the middle is empty, the third keeps its rest; one Undo restores all', async () => {
		const { project, ids, parts, deps, texts } = await threeScenes()
		const caret = await replaceParts(deps, parts, { text: 'X' })
		expect(await texts()).toEqual(['Alpha one\nAlpha tX', '', ' one\nGamma two'])
		expect(caret).toEqual({ sceneId: ids[0], offset: 18 })
		expect([...project.store.manuscript()]).toEqual([...ids])

		expect(await project.undo.undo()).not.toBeNull()
		expect(await texts()).toEqual(['Alpha one\nAlpha two', 'Beta', 'Gamma one\nGamma two'])
		expect(project.undo.canUndo()).toBe(true) // the text set up before is its own step
		await project.undo.redo()
		expect(await texts()).toEqual(['Alpha one\nAlpha tX', '', ' one\nGamma two'])
	})

	test('deleting leaves the caret where the selection began; a paragraph break and a slice insert there', async () => {
		const { project, ids, parts, deps, texts } = await threeScenes()
		expect(await replaceParts(deps, parts, null)).toEqual({ sceneId: ids[0], offset: 17 })
		expect(await texts()).toEqual(['Alpha one\nAlpha t', '', ' one\nGamma two'])
		await project.undo.undo()

		await replaceParts(deps, parts, { split: true })
		expect((await texts())[0]).toBe('Alpha one\nAlpha t\n')
		await project.undo.undo()

		const slice = Slice.maxOpen(paragraphs('pasted one', 'pasted two').content)
		const caret = await replaceParts(deps, parts, { slice })
		expect((await texts())[0]).toBe('Alpha one\nAlpha tpasted one\npasted two')
		expect(caret).toEqual({
			sceneId: ids[0],
			offset: 'Alpha one\nAlpha tpasted one\npasted two'.length,
		})
	})
})

describe('toggleMarkParts', () => {
	test('adds bold to all selected text in every scene, then removes it when all of it is bold', async () => {
		const { project, ids, parts, deps } = await threeScenes()
		const strong = project.profile.schema.marks.strong
		if (!strong) throw new Error('no strong mark')
		const boldText = async (id: string) => {
			const scene = await project.scenes.acquire(id)
			const xml = scene.body.toString()
			project.scenes.release(id)
			return xml
		}
		await toggleMarkParts(deps, parts, strong)
		expect(await boldText(ids[0])).toContain('<strong>wo</strong>')
		expect(await boldText(ids[1])).toContain('<strong>Beta</strong>')
		expect(await boldText(ids[2])).toContain('<strong>Gamma</strong>')
		expect(await boldText(ids[2])).not.toContain('<strong>Gamma two')
		await toggleMarkParts(deps, parts, strong)
		for (const id of ids) expect(await boldText(id)).not.toContain('strong')
	})
})

/** Makes a scene unreadable: an element from a newer version of the app. The scene stays held,
 * as the memory client could not compact it. */
async function breakScene(
	project: Awaited<ReturnType<typeof memoryProject>>['project'],
	id: string,
) {
	const scene = await project.scenes.acquire(id)
	scene.ydoc.transact(() => scene.body.insert(0, [new Y.XmlElement('figure')]), 'structure')
}

describe('a change that cannot be made whole is not made at all', () => {
	test('an unreadable scene in the selection: nothing changes, and the change is refused', async () => {
		const setup = await memoryProject()
		const { project, first } = setup
		await setText(project, first, 'One')
		const ids: SceneId[] = [first]
		for (const text of ['Two', 'Three', 'Four']) {
			const after = ids[ids.length - 1] as string
			ids.push((await project.store.createScene(null, after, { doc: paragraphs(text) })).id)
		}
		await breakScene(project, ids[2] as string)
		const deps = { scenes: project.scenes, undo: project.undo, profile: project.profile }
		const parts: Part[] = ids.map((sceneId) => ({ sceneId, part: { from: null, to: null } }))
		const before = await Promise.all([0, 1, 3].map((i) => textOf(project, ids[i] as string)))
		const canUndo = project.undo.canUndo()

		const typed = replaceParts(deps, parts, { text: 'X' })
		await expect(typed).rejects.toBeInstanceOf(EditRefused)
		await expect(typed).rejects.toMatchObject({ reason: 'unreadable' })
		const marked = toggleMarkParts(deps, parts, project.profile.schema.marks.strong as never)
		await expect(marked).rejects.toMatchObject({ reason: 'unreadable' })

		expect(await Promise.all([0, 1, 3].map((i) => textOf(project, ids[i] as string)))).toEqual(
			before,
		)
		expect(project.undo.canUndo()).toBe(canUndo)
	})

	test('a scene that cannot be loaded refuses the change, and the scenes that did load are released', async () => {
		const { project, ids, parts } = await threeScenes()
		const acquired: SceneId[] = []
		const released: SceneId[] = []
		let late: () => void = () => {}
		const deps: EditDeps = {
			scenes: {
				...project.scenes,
				prefetch: () => {},
				async acquire(id) {
					if (id === ids[1]) throw new Error('no such scene')
					// The third loads after the second has failed.
					if (id === ids[2]) await new Promise<void>((resolve) => (late = resolve))
					acquired.push(id)
					return project.scenes.acquire(id)
				},
				release(id) {
					released.push(id)
					project.scenes.release(id)
				},
				apply: project.scenes.apply,
				together: project.scenes.together,
			},
			undo: project.undo,
			profile: project.profile,
		}
		const typed = replaceParts(deps, parts, { text: 'X' })
		await Bun.sleep(1)
		late()
		await expect(typed).rejects.toMatchObject({ reason: 'load' })
		expect(released.sort()).toEqual(acquired.sort())
		expect(acquired).toContain(ids[2])
	})

	test('a selection that no longer holds is refused before anything changes', async () => {
		const { deps, parts, texts } = await threeScenes()
		const before = await texts()
		const typed = replaceParts(deps, parts, null, { valid: () => false })
		await expect(typed).rejects.toMatchObject({ reason: 'stale' })
		expect(await texts()).toEqual(before)
	})

	test('the change reaches storage in one message, to be stored in one transaction', async () => {
		const setup = await memoryProject()
		const { client, project, first } = setup
		await setText(project, first, 'Alpha one', 'Alpha two')
		const second = await project.store.createScene(null, first, { doc: paragraphs('Beta') })
		const third = await project.store.createScene(null, second.id, { doc: paragraphs('Gamma') })
		const deps = { scenes: project.scenes, undo: project.undo, profile: project.profile }
		const parts: Part[] = [
			{ sceneId: first, part: { from: 3, to: null } },
			{ sceneId: second.id, part: { from: null, to: null } },
			{ sceneId: third.id, part: { from: null, to: 2 } },
		]
		const single = client.calls.get('appendUpdate') ?? 0
		const sent = client.sent.length
		await replaceParts(deps, parts, { text: 'X' })
		expect(client.calls.get('appendUpdate') ?? 0).toBe(single)
		expect(client.batches).toEqual([client.sent.length - sent])
		expect(new Set(client.sent.slice(sent).map((u) => u.sceneId))).toEqual(
			new Set([first, second.id, third.id]),
		)
		// Undo, across the same scenes, is stored together too.
		await project.undo.undo()
		expect(client.calls.get('appendUpdate') ?? 0).toBe(single)
		expect(client.batches.length).toBe(2)
	})
})

describe('input where the selection begins between blocks', () => {
	/** A scene whose blocks are a paragraph, a scene break and a paragraph, and the next scene. */
	async function withBreak(firstBlocks: 'break-first' | 'break-middle') {
		const setup = await memoryProject()
		const { project, first } = setup
		await project.scenes.apply(first, 'edit', (doc) => {
			const { schema } = doc.type
			const para = (text: string) => schema.node('paragraph', null, schema.text(text))
			const brk = schema.node('scene_break')
			const blocks =
				firstBlocks === 'break-first' ? [brk, para('After')] : [para('Before'), brk, para('After')]
			return new Transform(doc).replaceWith(0, doc.content.size, blocks)
		})
		const next = await project.store.createScene(null, first, { doc: paragraphs('Next scene') })
		const deps = { scenes: project.scenes, undo: project.undo, profile: project.profile }
		return { project, first, next: next.id, deps }
	}

	test('typing over a selection that starts at a scene break keeps the typed text', async () => {
		const { project, first, next, deps } = await withBreak('break-middle')
		// "Before" is line 0, the break line 1 (offset 7), "After" line 2.
		const parts: Part[] = [
			{ sceneId: first, part: { from: 7, to: null } },
			{ sceneId: next, part: { from: null, to: 4 } },
		]
		const caret = await replaceParts(deps, parts, { text: 'Z' })
		expect(await textOf(project, first)).toBe('Before\nZ')
		expect(await textOf(project, next)).toBe(' scene')
		expect(caret).toEqual({ sceneId: first, offset: 8 })
	})

	test('Select All over a manuscript that begins with a scene break, then typing or pasting', async () => {
		for (const insert of ['text', 'slice', 'split'] as const) {
			const { project, first, next, deps } = await withBreak('break-first')
			const parts: Part[] = [
				{ sceneId: first, part: { from: 0, to: null } },
				{ sceneId: next, part: { from: null, to: 'Next scene'.length } },
			]
			const value =
				insert === 'text'
					? { text: 'Z' }
					: insert === 'slice'
						? { slice: Slice.maxOpen(paragraphs('Pasted').content) }
						: { split: true as const }
			await replaceParts(deps, parts, value)
			const text = await textOf(project, first)
			if (insert === 'text') expect(text).toBe('Z')
			else if (insert === 'slice') expect(text).toBe('Pasted')
			// The break replaces the selection, as Enter over a selected paragraph splits it.
			else expect(text).toBe('\n')
			expect(await textOf(project, next)).toBe('')
		}
	})
})
