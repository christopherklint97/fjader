// The editor pane's handling of composed input, autocorrect, and keyboard work that waits, over
// selections that span scenes (docs/specs/07-cross-scene-editing.md). Events are simulated in
// happy-dom: an input method's text is dispatched as ProseMirror would after reading the page,
// and a key the pane lets through is applied by the test as the browser would.

import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { t } from '../i18n'
import { memoryProject, paragraphs, setText, textOf, tick } from '../project/test-helpers'
import { currentToasts, dismissToast } from '../ui/toasts'
import { createEditorPane } from './pane'
import { removeTestDom, testDocument, testWindow } from './test-dom'

// The views, as they are created: the pane does not expose them.
const views = new Map<Element, EditorView>()
const proto = EditorView.prototype as unknown as { updateState(state: unknown): void }
const updateState = proto.updateState
proto.updateState = function (this: EditorView, state: unknown) {
	views.set(this.dom, this)
	updateState.call(this, state)
}

// Layout happy-dom does not have: every slot 20px high, in a viewport that shows them all.
const element = testWindow.HTMLElement.prototype as unknown as object
Object.defineProperty(element, 'offsetHeight', { configurable: true, get: () => 20 })
Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => 1000 })
Object.defineProperty(element, 'offsetTop', {
	configurable: true,
	get(this: HTMLElement) {
		if (!this.classList.contains('slot')) return 0
		return 20 * [...(this.parentElement?.children ?? [])].indexOf(this)
	},
})

const panes: { destroy(): void }[] = []
const clearToasts = () => {
	for (const toast of currentToasts()) dismissToast(toast.id)
}

beforeEach(clearToasts)
// No pane, and none of its messages, outlives its test.
afterEach(() => {
	for (const pane of panes.splice(0)) pane.destroy()
	clearToasts()
})
afterAll(removeTestDom)

const SELECT_ALL = { ctrlKey: true, key: 'a', code: 'KeyA' }

/** Scenes, the pane over them, and ways to act on it. With `unloadable`, the last scene's load
 * never ends (from before the pane is made, so that it is never shown). */
async function setup(...initial: string[]) {
	return setupWith({}, ...initial)
}

async function setupWith(options: { unloadable?: boolean }, ...initial: string[]) {
	const { project, first } = await memoryProject()
	await setText(project, first, initial[0] as string)
	const ids = [first]
	for (const text of initial.slice(1)) {
		const after = ids.at(-1) as string
		ids.push((await project.store.createScene(null, after, { doc: paragraphs(text) })).id)
	}
	// The setup is not the writer's to undo.
	project.undo.clear(ids)
	if (options.unloadable) {
		const last = ids.at(-1) as string
		const scenes = project.scenes as {
			has(id: string): boolean
			acquireNow(id: string): unknown
			acquire(id: string): Promise<unknown>
		}
		const { has, acquireNow, acquire } = scenes
		scenes.has = (id) => id !== last && has.call(scenes, id)
		scenes.acquireNow = (id) => (id === last ? null : acquireNow.call(scenes, id))
		scenes.acquire = (id) => (id === last ? new Promise(() => {}) : acquire.call(scenes, id))
	}
	const host = testDocument.createElement('div')
	testDocument.body.append(host)
	const navigator = {
		report() {},
		onGo: () => () => {},
		onSync: () => () => {},
		current: () => null,
	} as never
	const pane = createEditorPane(host, {
		paneId: 'p',
		profile: project.profile,
		project: project.store,
		scenes: project.scenes,
		undo: project.undo,
		navigator,
		storage: project.storage,
	})
	panes.push(pane)
	await tick(400)
	const dom = (i: number) => {
		const el = host.querySelector(`[data-scene-id="${ids[i]}"] .ProseMirror`)
		if (!el) throw new Error(`scene ${i} is not mounted`)
		return el
	}
	const view = (i: number) => views.get(dom(i)) as EditorView
	const fire = (i: number, type: string, props: object = {}) => {
		const Type = type.startsWith('key')
			? testWindow.KeyboardEvent
			: type === 'beforeinput'
				? testWindow.InputEvent
				: testWindow.Event
		const event = new Type(type, { bubbles: true, cancelable: true, ...props } as never)
		dom(i).dispatchEvent(event as never)
		return event
	}
	/** Selects from offset a in scene i to offset b in scene j. */
	const select = async (i: number, a: number, j: number, b: number) => {
		await pane.jumpTo({ sceneId: ids[i] as string, offset: a }, { focus: true })
		await pane.jumpTo({ sceneId: ids[j] as string, offset: b }, { focus: true })
		pane.setSelection({
			anchor: { sceneId: ids[i] as string, offset: a },
			head: { sceneId: ids[j] as string, offset: b },
		})
		await tick(30)
	}
	/** A composition in scene i that the input method ends at once. */
	const compose = (i: number, text: string) => {
		fire(i, 'compositionstart')
		const v = view(i)
		v.dispatch(v.state.tr.insertText(text))
		fire(i, 'compositionend')
	}
	/** A key press; one the pane lets through types its character, as the browser would. */
	const type = (i: number, key: string) => {
		const event = fire(i, 'keydown', { key })
		if (!event.defaultPrevented && key.length === 1) {
			const v = view(i)
			v.dispatch(v.state.tr.insertText(key))
		}
	}
	const texts = () => Promise.all(ids.map((id) => textOf(project, id)))
	const undo = async () => {
		await project.undo.undo()
		return texts()
	}
	/** Makes loading a scene take ms. */
	const slowLoads = (ms: number) => {
		const acquire = project.scenes.acquire
		;(project.scenes as { acquire: typeof acquire }).acquire = async (id) => {
			await tick(ms)
			return acquire(id)
		}
	}
	return { project, pane, ids, view, fire, select, compose, type, texts, undo, slowLoads }
}

const toasts = () => currentToasts().map((toast) => toast.message)

const A = 'Alpha one'
const B = 'Beta'
const C = 'there is'

test('a composition over a selection across scenes replaces it, as one undo step', async () => {
	const s = await setup(A, B, C)
	await s.select(0, 6, 2, 0)
	s.compose(2, 'xyz')
	await tick(200)
	expect(await s.texts()).toEqual(['Alpha xyz', '', C])
	expect(await s.undo()).toEqual([A, B, C])
})

test('a composed word that begins with the letter after the selection', async () => {
	const s = await setup(A, B, 'today is')
	await s.select(0, 6, 2, 0)
	s.compose(2, 'the')
	await tick(200)
	expect(await s.texts()).toEqual(['Alpha the', '', 'today is'])
	expect(await s.undo()).toEqual([A, B, 'today is'])
})

test('compositions back to back join: the second begins as the first ends', async () => {
	const s = await setup(A, B, C)
	await s.select(0, 6, 2, 0)
	s.compose(2, '한')
	s.compose(2, '글')
	await tick(300)
	expect(await s.texts()).toEqual(['Alpha 한글', '', C])
	expect(await s.undo()).toEqual([A, B, C])
})

test('compositions back to back with the head inside its scene', async () => {
	const s = await setup(A, B, C)
	await s.select(0, 6, 2, 5)
	s.compose(2, '한')
	s.compose(2, '글')
	await tick(300)
	expect(await s.texts()).toEqual(['Alpha 한글', '', ' is'])
	expect(await s.undo()).toEqual([A, B, C])
})

test('three syllables, each composed for 100 ms, the next beginning as one ends', async () => {
	const s = await setup(A, B, C)
	await s.select(0, 6, 2, 0)
	for (const syllable of ['한', '국', '어']) {
		s.fire(2, 'compositionstart')
		const v = s.view(2)
		v.dispatch(v.state.tr.insertText(syllable))
		await tick(100)
		s.fire(2, 'compositionend')
	}
	await tick(400)
	expect(await s.texts()).toEqual(['Alpha 한국어', '', C])
	expect(await s.undo()).toEqual([A, B, C])
})

test('a space typed as the composition ends waits and follows the word', async () => {
	const s = await setup(A, B, C)
	await s.select(0, 6, 2, 0)
	s.compose(2, 'xyz')
	const space = s.fire(2, 'beforeinput', { inputType: 'insertText', data: ' ' })
	expect(space.defaultPrevented).toBe(true)
	s.type(2, 'q')
	await tick(300)
	expect(await s.texts()).toEqual(['Alpha xyz q', '', C])
})

test('Select All twice, then a word that shares its first letters with the scene', async () => {
	const s = await setup('Den gamle', B, C)
	await s.pane.jumpTo({ sceneId: s.ids[0] as string, offset: 0 }, { focus: true })
	s.fire(0, 'keydown', SELECT_ALL)
	s.fire(0, 'keydown', SELECT_ALL)
	await tick(50)
	expect(s.pane.selection()?.head.sceneId).toBe(s.ids[2] as string)
	// The input method replaces what the scene's editor has selected: its whole text.
	s.compose(0, 'Det')
	await tick(200)
	expect(await s.texts()).toEqual(['Det', '', ''])
	expect(await s.undo()).toEqual(['Den gamle', B, C])
})

test('a composition that is cancelled leaves the selection', async () => {
	const s = await setup(A, B, C)
	await s.select(0, 6, 2, 4)
	const before = s.pane.selection()
	s.fire(2, 'compositionstart')
	s.fire(2, 'compositionend')
	await tick(200)
	expect(await s.texts()).toEqual([A, B, C])
	expect(s.pane.selection()).toEqual(before)
})

test('a scene in the selection changed during the composition: the word stays, nothing else changes', async () => {
	const s = await setup(A, B, C)
	await s.select(0, 6, 2, 0)
	s.fire(2, 'compositionstart')
	const v = s.view(2)
	v.dispatch(v.state.tr.insertText('xyz'))
	// Another pane, or a restore, changes the middle scene.
	await setText(s.project, s.ids[1] as string, 'Beta two')
	s.fire(2, 'compositionend')
	await tick(200)
	expect(await s.texts()).toEqual([A, 'Beta two', `xyz${C}`])
	expect(toasts()).toContain(t('editor.compose.kept'))
})

test('a word composed while Select All and Backspace wait for their scenes is kept', async () => {
	const s = await setup(A, B, C, 'Four', 'Five')
	await s.pane.jumpTo({ sceneId: s.ids[1] as string, offset: 0 }, { focus: true })
	s.fire(1, 'keydown', SELECT_ALL)
	s.fire(1, 'keydown', SELECT_ALL)
	await tick(50)
	s.slowLoads(200)
	s.fire(1, 'keydown', { key: 'Backspace' })
	await tick(20)
	// The scene's editor still has its whole text selected: the word replaces it there.
	s.compose(1, 'quick')
	await tick(1000)
	expect(await s.texts()).toEqual([A, 'quick', C, 'Four', 'Five'])
	expect(toasts()).toContain(t('editor.change.stale'))
	expect(await s.undo()).toEqual([A, B, C, 'Four', 'Five'])
})

test('autocorrect while a change waits is applied, and the change over its scene refused', async () => {
	const s = await setup(A, B, C)
	await s.select(0, 6, 2, 3)
	s.slowLoads(200)
	s.fire(2, 'keydown', { key: 'Backspace' })
	await tick(20)
	const replace = s.fire(2, 'beforeinput', { inputType: 'insertReplacementText', data: 'There' })
	expect(replace.defaultPrevented).toBe(false)
	// The browser replaces the word the input method named.
	const v = s.view(2)
	v.dispatch(v.state.tr.insertText('There', 1, 6))
	await tick(600)
	expect(await s.texts()).toEqual([A, B, 'There is'])
	expect(toasts()).toContain(t('editor.change.stale'))
})

test('a cut that waited is not made when the selection changed before the clipboard was ready', async () => {
	const s = await setup('Alpha one two', B, C)
	await s.select(0, 13, 2, 0)
	let written = ''
	class Item {
		constructor(readonly types: Record<string, Promise<Blob>>) {}
	}
	Object.defineProperty(testWindow, 'ClipboardItem', { configurable: true, value: Item })
	Object.defineProperty(testWindow.navigator, 'clipboard', {
		configurable: true,
		value: {
			write: async (items: Item[]) => {
				written = (await (await (items[0] as Item).types['text/plain'])?.text()) ?? ''
				await tick(150)
			},
		},
	})
	s.fire(2, 'keydown', { key: 'Backspace' })
	for (let i = 0; i < 3; i++) s.fire(2, 'keydown', { key: 'ArrowLeft', shiftKey: true })
	s.fire(2, 'cut')
	await tick(80)
	const v = s.view(0)
	v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 1, 6)))
	await tick(400)
	expect(written).not.toBe('')
	expect((await s.texts())[0]).toBe('Alpha one two')
	expect(toasts()).toContain(t('editor.cut.changed'))
})

test('a copy that waited does not hold up what is typed after it', async () => {
	const s = await setup(A, B, C)
	await s.select(0, 6, 2, 5)
	Object.defineProperty(testWindow.navigator, 'clipboard', {
		configurable: true,
		value: { write: () => new Promise(() => {}), writeText: () => new Promise(() => {}) },
	})
	s.fire(2, 'keydown', { key: 'Backspace' })
	s.fire(2, 'keydown', { key: 'Home', ctrlKey: true, shiftKey: true })
	s.fire(2, 'copy')
	await tick(300)
	s.type(0, 'q')
	await tick(100)
	expect((await s.texts()).join('|')).toContain('q')
})

test('a cut whose clipboard write never ends is given up, and the pane goes on', async () => {
	const s = await setup('Alpha one two', B, C)
	await s.select(0, 13, 2, 0)
	Object.defineProperty(testWindow.navigator, 'clipboard', {
		configurable: true,
		value: { write: () => new Promise(() => {}), writeText: () => new Promise(() => {}) },
	})
	s.fire(2, 'keydown', { key: 'Backspace' })
	for (let i = 0; i < 3; i++) s.fire(2, 'keydown', { key: 'ArrowLeft', shiftKey: true })
	s.fire(2, 'cut')
	await tick(10_300)
	expect((await s.texts())[0]).toBe('Alpha one two')
	expect(toasts()).toContain(t('editor.cut.failed'))
	s.type(0, 'q')
	await tick(50)
	expect((await s.texts())[0]).toContain('q')
}, 15_000)

test('a scene that never loads holds up Select All for the limit, then the pane goes on', async () => {
	const s = await setupWith({ unloadable: true }, A, B, C)
	await s.pane.jumpTo({ sceneId: s.ids[0] as string, offset: 0 }, { focus: true })
	s.fire(0, 'keydown', SELECT_ALL)
	s.fire(0, 'keydown', SELECT_ALL)
	await tick(10_300)
	expect(toasts()).toContain(t('editor.wait.timeout'))
	s.type(0, 'q')
	await tick(50)
	expect(await textOf(s.project, s.ids[0] as string)).toContain('q')
}, 20_000)
