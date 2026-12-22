import '../test-dom'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Node as PMNode } from 'prosemirror-model'
import { TextSelection } from 'prosemirror-state'
import { Transform } from 'prosemirror-transform'
import type { EditorView } from 'prosemirror-view'
import * as Y from 'yjs'
import { SceneDocError } from '../../model/convert'
import { GEN_1 } from '../../model/test-docs'
import { plainText } from '../../model/text'
import type { SceneId } from '../../model/types'
import { memoryProject, paragraphs, textOf, tick } from '../../project/test-helpers'
import type { Project } from '../../project/types'
import { installTestDom, removeTestDom, testDocument } from '../test-dom'
import { type OutsideRanges, outsideKey } from './decorations'
import { createSceneView, type SceneHooks } from './scene'

beforeAll(installTestDom)
afterAll(removeTestDom)

const noop = () => {}

function hooks(outside: OutsideRanges[] = []): SceneHooks {
	return {
		lang: 'en',
		label: 'Scene',
		placeholder: 'Empty scene',
		outside: () => outside,
		onTransaction: noop,
		onKey: () => false,
		onHistory: noop,
	}
}

async function mounted(project: Project, sceneId: SceneId, outside?: OutsideRanges[]) {
	const slot = testDocument.createElement('div')
	testDocument.body.append(slot)
	const doc = await project.scenes.acquire(sceneId)
	const scene = createSceneView(slot, doc, project.profile, project.scenes, hooks(outside))
	return {
		slot,
		scene,
		view: scene.view,
		close() {
			scene.destroy()
			project.scenes.release(sceneId)
			slot.remove()
		},
	}
}

const schema = (project: Project) => project.profile.schema

function typeAt(view: EditorView, pos: number, text: string) {
	view.dispatch(view.state.tr.insertText(text, pos))
}

describe('a mounted scene', () => {
	test("the editor carries the attributes of the DOM contract and is the slot's only child", async () => {
		const { project, first } = await memoryProject()
		const { slot, view, close } = await mounted(project, first)
		expect(slot.childElementCount).toBe(1)
		expect(slot.firstElementChild).toBe(view.dom)
		expect(view.dom.getAttribute('spellcheck')).toBe('true')
		expect(view.dom.getAttribute('lang')).toBe('en')
		expect(view.dom.hasAttribute('data-fjader')).toBe(true)
		close()
	})

	test('typing reaches the Y.Doc and becomes one undo step', async () => {
		const { project, first } = await memoryProject()
		const { view, close } = await mounted(project, first)
		typeAt(view, 1, 'Hello')
		expect(await textOf(project, first)).toBe('Hello')
		expect(project.undo.canUndo()).toBe(true)
		await project.undo.undo()
		expect(plainText(view.state.doc)).toBe('')
		close()
	})

	test('SceneStore.apply on the mounted scene updates the editor (criterion 8)', async () => {
		const { project, first } = await memoryProject()
		const { view, close } = await mounted(project, first)
		await project.scenes.apply(first, 'edit', (doc) =>
			new Transform(doc).replaceWith(0, doc.content.size, paragraphs('From outside').content),
		)
		expect(plainText(view.state.doc)).toBe('From outside')
		await project.scenes.apply(first, 'structure', (doc) =>
			new Transform(doc).replaceWith(0, doc.content.size, paragraphs('Moved', 'here').content),
		)
		expect(plainText(view.state.doc)).toBe('Moved\nhere')
		close()
	})

	test('SceneStore.apply that empties a scene just mounted reaches the Y.Doc', async () => {
		const { project, first } = await memoryProject()
		await project.scenes.apply(first, 'edit', (doc) =>
			new Transform(doc).replaceWith(0, doc.content.size, paragraphs('Some', 'text').content),
		)
		// The editor's first change empties it (a selection across scenes covers all of it).
		const { view, close } = await mounted(project, first)
		await project.scenes.apply(first, 'edit', (doc) =>
			new Transform(doc).replaceWith(0, doc.content.size, paragraphs('').content),
		)
		expect(plainText(view.state.doc)).toBe('')
		expect(await textOf(project, first)).toBe('')
		close()
	})

	test('an empty scene shows the placeholder', async () => {
		const { project, first } = await memoryProject()
		const { view, close } = await mounted(project, first)
		const placeholder = view.dom.querySelector('.placeholder')
		expect(placeholder?.getAttribute('data-placeholder')).toBe('Empty scene')
		typeAt(view, 1, 'x')
		expect(view.dom.querySelector('.placeholder')).toBeNull()
		close()
	})
})

describe('a scene that cannot be shown', () => {
	async function broken(build: (body: Y.XmlFragment) => void) {
		// A Y.Doc of its own: the stores would refuse to save such content.
		const { project } = await memoryProject()
		const ydoc = new Y.Doc()
		const body = ydoc.getXmlFragment('body')
		build(body)
		const doc = { sceneId: 'broken' as SceneId, ydoc, body, undo: new Y.UndoManager(body) }
		const before = Y.encodeStateAsUpdate(ydoc)
		const slot = testDocument.createElement('div')
		let error: unknown
		try {
			createSceneView(slot, doc, project.profile, project.scenes, hooks())
		} catch (e) {
			error = e
		}
		expect(Y.encodeStateAsUpdate(ydoc)).toEqual(before)
		expect(slot.childElementCount).toBe(0)
		return error
	}

	test('content from a newer schema is not bound and the Y.Doc is unchanged', async () => {
		const error = await broken((body) => body.insert(0, [new Y.XmlElement('figure')]))
		expect(error).toBeInstanceOf(SceneDocError)
		expect((error as SceneDocError).code).toBe('newer-schema')
	})

	test('content that breaks the schema is not bound and the Y.Doc is unchanged', async () => {
		const error = await broken((body) => {
			const outer = new Y.XmlElement('paragraph')
			outer.insert(0, [new Y.XmlElement('paragraph')])
			body.insert(0, [outer])
		})
		expect(error).toBeInstanceOf(SceneDocError)
		expect((error as SceneDocError).code).toBe('corrupt')
	})
})

describe('provenance and undo', () => {
	// Decision (architecture.md section 4.3): undo restores the exact earlier document, so undoing
	// the edit that made an `ai` span `ai-edited` makes it `ai` again.
	test('undoing an edit inside an ai span restores the span as ai', async () => {
		const { project, first } = await memoryProject()
		const s = schema(project)
		const mark = s.mark('provenance', { origin: 'ai', gen: GEN_1 })
		const doc = s.node('doc', null, [s.node('paragraph', null, [s.text('Generated text', [mark])])])
		await project.scenes.apply(first, 'structure', (old) =>
			new Transform(old).replaceWith(0, old.content.size, doc.content),
		)
		const { view, close } = await mounted(project, first)
		typeAt(view, 5, 'X')
		const origins = (node: PMNode) => {
			const out: string[] = []
			node.descendants((n) => {
				if (n.isText) out.push(String(n.marks[0]?.attrs.origin ?? 'typed'))
			})
			return out
		}
		expect(origins(view.state.doc)).toEqual(['ai-edited'])
		await project.undo.undo()
		expect(plainText(view.state.doc)).toBe('Generated text')
		expect(origins(view.state.doc)).toEqual(['ai'])
		// Undo produced no further step of its own: redo brings the edit back.
		expect(project.undo.canRedo()).toBe(true)
		await project.undo.redo()
		expect(plainText(view.state.doc)).toBe('GeneXrated text')
		expect(origins(view.state.doc)).toEqual(['ai-edited'])
		close()
	})
})

describe('outside decorations', () => {
	test('ranges become inline decorations and survive a change through the binding', async () => {
		const { project, first } = await memoryProject()
		await project.scenes.apply(first, 'structure', (old) =>
			new Transform(old).replaceWith(0, old.content.size, paragraphs('one two', 'three').content),
		)
		const outside: OutsideRanges[] = [{ className: 'hit', ranges: [{ start: 4, end: 7 }] }]
		const { view, scene, close } = await mounted(project, first, outside)
		const ranges = () =>
			outsideKey
				.getState(view.state)
				?.find()
				.map((d) => [d.from, d.to])
		expect(ranges()).toEqual([[5, 8]])
		outside.push({ className: 'hit', ranges: [{ start: 8, end: 13 }] })
		scene.refreshOutside()
		expect(ranges()).toEqual([
			[5, 8],
			[10, 15],
		])
		await project.scenes.apply(first, 'structure', (old) =>
			new Transform(old).replaceWith(0, old.content.size, paragraphs('one two', 'three').content),
		)
		expect(ranges()).toEqual([
			[5, 8],
			[10, 15],
		])
		expect(view.dom.querySelectorAll('.hit')).toHaveLength(2)
		close()
	})

	test('typing maps the decorations', async () => {
		const { project, first } = await memoryProject()
		await project.scenes.apply(first, 'structure', (old) =>
			new Transform(old).replaceWith(0, old.content.size, paragraphs('one two').content),
		)
		const { view, close } = await mounted(project, first, [
			{ className: 'hit', ranges: [{ start: 4, end: 7 }] },
		])
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
		typeAt(view, 1, 'ab')
		expect(
			outsideKey
				.getState(view.state)
				?.find()
				.map((d) => [d.from, d.to]),
		).toEqual([[7, 10]])
		await tick()
		close()
	})
})
