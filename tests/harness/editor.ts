// The editor harness page's script: an editor pane over an open project, with the stores and test
// helpers on `window`, for tests/e2e/editor.e2e.ts and tests/perf/editor.perf.ts. The page adds
// nothing to the pane; the app's own screen is tested in tests/e2e/editor-app.e2e.ts.
import '../../src/ui/tokens.css'
import '../../src/editor/editor.css'
import type { MarkType } from 'prosemirror-model'
import { Transform } from 'prosemirror-transform'
import { createEditorPane, type EditorEvent, type EditorPane } from '../../src/editor'
import { compareWithCurrent } from '../../src/features/snapshots/compare'
import { restoreSnapshot } from '../../src/features/snapshots/restore'
import { docFromYdoc } from '../../src/model/convert'
import { plainText, posAtOffset } from '../../src/model/text'
import { openProject } from '../../src/project'
import type { Project } from '../../src/project/types'
import { createStorageClient } from '../../src/storage/client'
import { currentToasts } from '../../src/ui/toasts'
import {
	countCorrections,
	LatencyMeter,
	type ScrollResult,
	scrollScripted,
	velocityOf,
	watchScroll,
} from './editor-perf'
import { mountTargets, timeWholeSelection } from './targets'

const host = document.getElementById('host') as HTMLElement

let project: Project | null = null
let pane: EditorPane | null = null
const events: EditorEvent[] = []
let corrections: ReturnType<typeof countCorrections> | null = null
let meter: LatencyMeter | null = null
let watch: { stop(): ScrollResult } | null = null
let unmountTargets: (() => void) | null = null

const need = <T>(value: T | null, what: string): T => {
	if (value === null) throw new Error(`no ${what}: call editor.open() first`)
	return value
}

const scroller = () => host.querySelector('.fj-editor') as HTMLElement
const slots = () => [...host.querySelectorAll<HTMLElement>('.slot')]
const isMounted = (slot: Element) =>
	slot.firstElementChild?.classList.contains('ProseMirror') === true

/** The block elements in document order: folder headings and the editors' top-level blocks. */
const blocks = () =>
	[...host.querySelectorAll<HTMLElement>('.folder-title, .slot')].flatMap((el) =>
		el.classList.contains('slot') && isMounted(el)
			? [...(el.firstElementChild as HTMLElement).children].map((c) => c as HTMLElement)
			: [el],
	)

/** A block named by its scene (or folder) and its index in the editor: ProseMirror redraws its own
 * DOM, so neither an attribute nor an element reference would survive. */
const keyOf = (el: HTMLElement): string => {
	const parent = el.parentElement
	if (parent?.classList.contains('ProseMirror')) {
		const slot = el.closest<HTMLElement>('.slot')
		return `${slot?.dataset.sceneId}#${[...parent.children].indexOf(el)}`
	}
	return el.dataset.sceneId ?? `folder:${el.dataset.nodeId}`
}
let marked: string | null = null

const firstBlock = (): HTMLElement | undefined => {
	const top = scroller().getBoundingClientRect().top
	return blocks().find((b) => b.getBoundingClientRect().bottom > top + 0.5)
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

const editor = {
	ready: true,
	events,
	get pane() {
		return need(pane, 'pane')
	},
	get project() {
		return need(project, 'project')
	},

	/** Imports the fixture (dist-harness/fixture.fjader) as project `projectId`. */
	async importFixture(projectId = 'fixture') {
		const response = await fetch('./fixture.fjader')
		if (!response.ok) throw new Error(`no fixture: ${response.status}`)
		const client = createStorageClient()
		await client.open({ projectId, importFrom: new Uint8Array(await response.arrayBuffer()) })
		await client.close()
	},

	/** Opens the project and creates the pane, as the project screen does. */
	async open(projectId = 'fixture') {
		project = await openProject(projectId)
		pane = createEditorPane(host, {
			paneId: 'main',
			profile: project.profile,
			project: project.store,
			scenes: project.scenes,
			undo: project.undo,
			navigator: project.navigator,
			storage: project.storage,
		})
		pane.subscribe((e) => events.push(e))
		corrections = countCorrections(scroller())
	},

	/** Destroys the pane and closes the project, saving everything. */
	async close() {
		editor.unmountTargets()
		pane?.destroy()
		pane = null
		await project?.close()
		project = null
	},

	/** A scene's text as the SceneStore holds it. */
	async text(sceneId: string): Promise<string> {
		const p = need(project, 'project')
		const doc = await p.scenes.acquire(sceneId)
		try {
			return plainText(docFromYdoc(doc.ydoc, p.profile))
		} finally {
			p.scenes.release(sceneId)
		}
	},

	/** Inserts text at the start of a scene through SceneStore.apply, as find and replace will. */
	insertAtStart(sceneId: string, text: string, origin: 'edit' | 'structure' = 'edit') {
		return need(project, 'project').scenes.apply(sceneId, origin, (doc) =>
			new Transform(doc).insert(1, doc.type.schema.text(text)),
		)
	},

	/** Takes a manual snapshot of a scene; returns its id. */
	async snapshot(sceneId: string): Promise<string> {
		return (await need(project, 'project').storage.createSnapshot(sceneId, 'manual')).id
	},

	/** Restores a snapshot as the snapshots panel does. */
	async restoreSnapshot(id: string): Promise<void> {
		await restoreSnapshot(need(project, 'project'), id)
	},

	/** The text of a scene that carries the mark, and each marked run's attributes. */
	async marked(sceneId: string, mark: string): Promise<{ text: string; attrs: unknown[] }> {
		const p = need(project, 'project')
		const doc = await p.scenes.acquire(sceneId)
		try {
			let text = ''
			const attrs: unknown[] = []
			docFromYdoc(doc.ydoc, p.profile).descendants((node) => {
				const found = node.marks.find((m) => m.type.name === mark)
				if (node.isText && found) {
					text += node.text
					attrs.push(found.attrs)
				}
			})
			return { text, attrs }
		} finally {
			p.scenes.release(sceneId)
		}
	},

	/** Marks a scene's text between two offsets as written by AI, through SceneStore.apply. */
	addProvenance(sceneId: string, from: number, to: number, gen: string) {
		const p = need(project, 'project')
		return p.scenes.apply(sceneId, 'edit', (doc) =>
			new Transform(doc).addMark(
				posAtOffset(doc, from),
				posAtOffset(doc, to),
				(doc.type.schema.marks.provenance as MarkType).create({ origin: 'ai', gen }),
			),
		)
	},

	/** What a copy or cut in the focused editor puts on the clipboard, as the pane writes it: on
	 * the event's data at once, or afterwards through navigator.clipboard (which is replaced for
	 * the call, so that the test reads what was written without the system clipboard). */
	async copy(type: 'copy' | 'cut' = 'copy'): Promise<{ text: string; html: string }> {
		const clipboard = navigator.clipboard as Partial<Clipboard>
		let written: Promise<{ text: string; html: string }> | null = null
		const read = async (items: ClipboardItem[]) => {
			const item = items[0] as ClipboardItem
			const text = await (await item.getType('text/plain')).text()
			const html = await (await item.getType('text/html')).text()
			return { text, html }
		}
		clipboard.write = (items: ClipboardItem[]) => {
			written = read(items)
			return written.then(() => {})
		}
		clipboard.writeText = (text: string) => {
			written = Promise.resolve({ text, html: '' })
			return Promise.resolve()
		}
		try {
			const data = new DataTransfer()
			const target = document.activeElement ?? document.body
			target.dispatchEvent(
				new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }),
			)
			if (written) return await written
			return { text: data.getData('text/plain'), html: data.getData('text/html') }
		} finally {
			delete clipboard.write
			delete clipboard.writeText
		}
	},

	/** Pastes data into the focused editor, as the browser's paste event would. */
	paste(types: Record<string, string>) {
		const data = new DataTransfer()
		for (const [type, value] of Object.entries(types)) data.setData(type, value)
		const target = document.activeElement ?? document.body
		target.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
		)
	},

	/** The viewport point at the start of a character of a mounted scene's first or last block. */
	pointAt(sceneId: string, index: number, last = false): { x: number; y: number } {
		const editor = host.querySelector(`.slot[data-scene-id="${sceneId}"] > .ProseMirror`)
		const block = last ? editor?.lastElementChild : editor?.firstElementChild
		const walker = document.createTreeWalker(block as Node, NodeFilter.SHOW_TEXT)
		let left = index
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const length = (node as Text).length
			if (left < length) {
				const range = document.createRange()
				range.setStart(node, left)
				range.setEnd(node, left + 1)
				const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
				return { x: rect.left + 1, y: (rect.top + rect.bottom) / 2 }
			}
			left -= length
		}
		throw new Error(`no character ${index} in that block of ${sceneId}`)
	},

	scroller,
	frame,

	/** The messages shown to the writer (toasts), oldest first. */
	toasts: () => currentToasts().map((toast) => toast.message),

	/** The ids of the scenes with a mounted editor. */
	mounted: () =>
		slots()
			.filter(isMounted)
			.map((s) => s.dataset.sceneId as string),

	/** The ids of the scenes whose slots are within two viewport heights of the viewport. */
	inWindow(): string[] {
		const box = scroller().getBoundingClientRect()
		const margin = 2 * box.height + 2
		return slots()
			.filter((s) => {
				const r = s.getBoundingClientRect()
				return r.bottom > box.top - margin && r.top < box.bottom + margin
			})
			.map((s) => s.dataset.sceneId as string)
	},

	/** The ids of the scenes whose slots intersect the viewport. */
	visible(): string[] {
		const box = scroller().getBoundingClientRect()
		return slots()
			.filter((s) => {
				const r = s.getBoundingClientRect()
				return r.bottom > box.top && r.top < box.bottom
			})
			.map((s) => s.dataset.sceneId as string)
	},

	/** Scrolls from top to bottom, `step` px per frame, and records per frame the mounted scenes
	 * that are neither in the window nor pinned, the number of elements in the document, and the
	 * longest time a slot intersecting the viewport stayed unmounted. */
	async scrollThrough(step: number) {
		const s = scroller()
		s.scrollTop = 0
		await frame()
		let excess = 0
		let maxElements = 0
		let frames = 0
		const blankSince = new Map<string, number>()
		let longestBlank = 0
		while (true) {
			const pinned = new Set(
				need(pane, 'pane').selection() ? [need(pane, 'pane').selection()?.head.sceneId] : [],
			)
			const allowed = new Set(editor.inWindow())
			for (const id of editor.mounted()) if (!allowed.has(id) && !pinned.has(id)) excess++
			maxElements = Math.max(maxElements, document.getElementsByTagName('*').length)
			const now = performance.now()
			const mounted = new Set(editor.mounted())
			const visible = editor.visible()
			for (const id of visible) {
				if (mounted.has(id)) blankSince.delete(id)
				else if (!blankSince.has(id)) blankSince.set(id, now)
			}
			for (const [id, since] of blankSince) {
				if (!visible.includes(id)) blankSince.delete(id)
				else longestBlank = Math.max(longestBlank, now - since)
			}
			frames++
			if (s.scrollTop + s.clientHeight >= s.scrollHeight - 1) break
			s.scrollTop += step
			await frame()
		}
		return { excess, maxElements, frames, longestBlank }
	},

	/** Marks the first block in the viewport and returns its text. */
	markFirstBlock(): string {
		const first = firstBlock()
		marked = first ? keyOf(first) : null
		return first?.textContent ?? ''
	},

	/** Whether the marked block is still the first in the viewport. */
	firstBlockIsMarked(): boolean {
		const first = firstBlock()
		return marked !== null && first !== undefined && keyOf(first) === marked
	},

	/** The first block in the viewport and the marked one, for failure messages. */
	describeFirstBlock(): string {
		const top = scroller().getBoundingClientRect().top
		const describe = (el: Element | undefined) => {
			if (!el) return null
			const r = el.getBoundingClientRect()
			return {
				key: keyOf(el as HTMLElement),
				top: Math.round(r.top - top),
				height: Math.round(r.height),
				text: (el.textContent ?? '').slice(0, 30),
			}
		}
		return JSON.stringify({
			scrollTop: scroller().scrollTop,
			width: scroller().clientWidth,
			first: describe(firstBlock()),
			marked: describe(blocks().find((b) => keyOf(b) === marked)),
		})
	},

	/** The marked block's distance from the viewport's top, in px. */
	markedTop(): number | null {
		const element = blocks().find((b) => keyOf(b) === marked)
		if (!element) return null
		return element.getBoundingClientRect().top - scroller().getBoundingClientRect().top
	},

	/** The scene holding the DOM selection and whether the caret is inside the viewport. */
	caret(): { sceneId: string | null; inView: boolean; focused: boolean } {
		const selection = getSelection()
		const node = selection?.focusNode ?? null
		const element = node instanceof Element ? node : (node?.parentElement ?? null)
		const slot = element?.closest<HTMLElement>('.slot') ?? null
		let inView = false
		if (selection && selection.rangeCount > 0) {
			const range = selection.getRangeAt(0).cloneRange()
			range.collapse(false)
			const rects = range.getClientRects()
			const rect = rects[rects.length - 1] ?? element?.getBoundingClientRect()
			const box = scroller().getBoundingClientRect()
			inView = !!rect && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
		}
		const focused = document.activeElement?.classList.contains('ProseMirror') === true
		return { sceneId: slot?.dataset.sceneId ?? null, inView, focused }
	},

	/** Mounts the word-targets indicator with both targets set (docs/specs/12-word-targets.md). */
	async mountTargets(targets = { targetWords: 1_000_000, targetDaily: 1000 }) {
		unmountTargets?.()
		unmountTargets = await mountTargets(need(project, 'project'), need(pane, 'pane'), targets)
	},
	unmountTargets() {
		unmountTargets?.()
		unmountTargets = null
	},
	/** The indicator's text, or null when it is not mounted. */
	targetsText: (): string | null =>
		document.querySelector('#targets .fj-targets__button')?.textContent ?? null,

	/** Budget measurements (tests/perf/editor.perf.ts). */
	perf: {
		/** Counting a selection over the whole fixture (docs/specs/12-word-targets.md). */
		selectionWords: () => timeWholeSelection(need(project, 'project')),
		/** jumpTo with focus, timed to its promise: the frame with the caret has been produced. */
		async jump(sceneId: string, offset = 0): Promise<number> {
			const start = performance.now()
			await need(pane, 'pane').jumpTo({ sceneId, offset }, { focus: true })
			return performance.now() - start
		},
		/** The scene whose word count is closest to `words`. */
		sceneNear(words: number): { sceneId: string; chars: number } {
			const store = need(project, 'project').store
			let best = { sceneId: '', chars: 0, distance: Number.POSITIVE_INFINITY }
			for (const id of store.manuscript()) {
				const stats = store.stats(id)
				const distance = Math.abs(stats.words - words)
				if (distance < best.distance) best = { sceneId: id, chars: stats.chars, distance }
			}
			return { sceneId: best.sceneId, chars: best.chars }
		},
		/** Restoring a snapshot of a scene shown in the editor (docs/specs/11-snapshots.md): from
		 * the call to the text painted. The scene is changed after the snapshot, and the result is
		 * checked. */
		async restore(sceneId: string): Promise<number> {
			const p = need(project, 'project')
			await editor.perf.jump(sceneId)
			const before = await editor.text(sceneId)
			const snapshot = await p.storage.createSnapshot(sceneId, 'manual')
			await editor.insertAtStart(sceneId, 'Changed after the snapshot. ')
			await frame()
			const start = performance.now()
			await restoreSnapshot(p, snapshot.id)
			await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
			const ms = performance.now() - start
			if ((await editor.text(sceneId)) !== before) throw new Error('the restore changed the text')
			return ms
		},
		/** Comparing a snapshot of a scene with its text after a few words were changed
		 * (docs/specs/11-snapshots.md): the whole comparison, from the stored state to the result. */
		async compare(sceneId: string): Promise<{ ms: number; edits: number }> {
			const p = need(project, 'project')
			const snapshot = await p.storage.createSnapshot(sceneId, 'manual')
			let edits = 0
			await p.scenes.apply(sceneId, 'edit', (doc) => {
				// A word at the start of every tenth paragraph.
				const at: number[] = []
				doc.forEach((node, offset, index) => {
					if (index % 10 === 0 && node.isTextblock) at.push(offset + 1)
				})
				edits = at.length
				const tr = new Transform(doc)
				for (const pos of at.reverse()) tr.insert(pos, doc.type.schema.text('Changed '))
				return tr
			})
			const start = performance.now()
			const changes = await compareWithCurrent(p, snapshot)
			const ms = performance.now() - start
			if (!changes.some((c) => c.kind === 'paragraph')) throw new Error('nothing differs')
			return { ms, edits }
		},
		/** Select All twice and Copy in the focused editor (docs/specs/07-cross-scene-editing.md):
		 * from the first key press to the clipboard content ready. */
		async copyAll(): Promise<{ ms: number; selected: number; chars: number }> {
			const p = need(project, 'project')
			const target = document.activeElement as HTMLElement
			const apple = /mac|iphone|ipad|ipod|ios/i.test(navigator.platform)
			const ids = p.store.manuscript()
			const last = ids[ids.length - 1] as string
			const start = performance.now()
			for (let i = 0; i < 2; i++) {
				target.dispatchEvent(
					new KeyboardEvent('keydown', {
						key: 'a',
						code: 'KeyA',
						ctrlKey: !apple,
						metaKey: apple,
						bubbles: true,
						cancelable: true,
					}),
				)
			}
			while (need(pane, 'pane').selection()?.head.sceneId !== last) {
				await new Promise((resolve) => setTimeout(resolve, 0))
			}
			const selected = performance.now() - start
			const { text } = await editor.copy()
			return { ms: performance.now() - start, selected, chars: text.length }
		},
		/** The storage worker's part of copying the whole manuscript, alone. */
		async storageCopy(): Promise<number> {
			const p = need(project, 'project')
			const parts = p.store.manuscript().map((sceneId) => ({ sceneId, from: null, to: null }))
			const start = performance.now()
			await p.storage.clipboardContent(parts)
			return performance.now() - start
		},
		/** Deletes a selection from one scene's middle to the middle of the scene `count` scenes
		 * later: from the key press to the change stored in every scene and the caret placed. */
		async deleteAcross(sceneId: string, count: number): Promise<number> {
			const p = need(project, 'project')
			const ids = p.store.manuscript()
			const end = ids[ids.indexOf(sceneId) + count] as string
			const current = need(pane, 'pane')
			current.setSelection({ anchor: { sceneId, offset: 5 }, head: { sceneId: end, offset: 5 } })
			while (current.selection()?.head.sceneId !== end) {
				await new Promise((resolve) => setTimeout(resolve, 0))
			}
			await frame()
			const target = document.activeElement as HTMLElement
			const start = performance.now()
			target.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }),
			)
			await new Promise((resolve) => setTimeout(resolve, 0))
			while (scroller().classList.contains('fj-editor--busy')) {
				await new Promise((resolve) => setTimeout(resolve, 0))
			}
			const ms = performance.now() - start
			const middle = ids[ids.indexOf(sceneId) + 1] as string
			if ((await editor.text(middle)) !== '') throw new Error('the middle scene was not emptied')
			return ms
		},
		latencyStart() {
			meter = new LatencyMeter(document)
		},
		latencyStop(): number[] {
			const samples = meter?.stop() ?? []
			meter = null
			return samples
		},
		scroll(kind: 'slow' | 'fling', seconds?: number): Promise<ScrollResult> {
			const s = scroller()
			const velocity = velocityOf(kind, seconds)
			const drive = corrections?.drive ?? (<T>(fn: () => T) => fn())
			return scrollScripted(s, velocity, (top) =>
				drive(() => {
					s.scrollTop = top
				}),
			)
		},
		watchStart() {
			const counter = corrections
			watch = watchScroll(scroller(), () => counter?.total() ?? 0)
		},
		watchStop(): ScrollResult | null {
			const result = watch?.stop() ?? null
			watch = null
			return result
		},
	},

	slotOf: (sceneId: string) => host.querySelector<HTMLElement>(`.slot[data-scene-id="${sceneId}"]`),
}

declare global {
	interface Window {
		editor: typeof editor
	}
}

window.editor = editor
