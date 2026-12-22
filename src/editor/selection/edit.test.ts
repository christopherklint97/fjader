// Editing a selection that spans scenes (docs/specs/07-cross-scene-editing.md, criteria 7 to 9),
// through the stores of a memory project: no scene is mounted, so every change loads its scene.
import { describe, expect, test } from 'bun:test'
import { Slice } from 'prosemirror-model'
import { memoryProject, paragraphs, setText, textOf } from '../../project/test-helpers'
import { type Part, replaceParts, toggleMarkParts } from './edit'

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
