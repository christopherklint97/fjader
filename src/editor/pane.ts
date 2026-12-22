// The editor pane (architecture.md section 8, docs/specs/05-editor-windowing.md): the manuscript
// as one scrolling column of slots, with an editor mounted in each slot near the viewport.
import type { MarkType, Node as PMNode } from 'prosemirror-model'
import { Selection, TextSelection, type Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { t } from '../i18n'
import { type ClipboardPiece, clipboardOf, partOf, pieceOf } from '../model/clipboard'
import { docFromYdoc, SceneDocError } from '../model/convert'
import { countWords, offsetAtPos, posAtOffset } from '../model/text'
import type { GoOptions, NodeId, Position, SceneId, TextRange } from '../model/types'
import { isApple, isTouch } from '../platform/env'
import { keyboardInset, subscribeKeyboard } from '../platform/keyboard'
import { matchesShortcut } from '../platform/shortcuts'
import type { SceneDoc } from '../project/types'
import { sliceFromClipboard } from './clipboard/content'
import { type Motion, motionOf, wordStep } from './keys/motion'
import type { OutsideRanges } from './scene/decorations'
import { commandFor, formatStateOf, sameFormat } from './scene/format'
import { createSceneView, type SceneHooks, type SceneView } from './scene/scene'
import {
	type CrossRange,
	crossKey,
	isCross,
	ordered,
	partsOf,
	rangeIn,
	sameRange,
} from './selection/cross'
import { type Insert, type Part, replaceParts, toggleMarkParts } from './selection/edit'
import { type Item, idsToMove, manuscriptItems } from './structure'
import type {
	EditorCommand,
	EditorEvent,
	EditorPane,
	EditorPaneDeps,
	FormatState,
	ProjectSelection,
} from './types'
import {
	type Anchor,
	anchorOf,
	captureAnchor,
	keepAnchor,
	nativeAnchoring,
	restoreAnchor,
} from './windowing/anchor'
import { Heights, measureLayout } from './windowing/heights'
import { inSpan, missing, outside, type Plan, planWindow } from './windowing/window'

/** The performance mark set when the caret is first painted after opening (the open budget). */
export const CARET_READY_MARK = 'fjader:caret-ready'

const REPORT_MS = 250
/** Where a revealed caret is put, as a fraction of the viewport height from its top. */
const REVEAL_AT = 0.35
/** After a failed load, how long a slot waits before it is loaded again. */
const RETRY_MS = 2000
/** The same for a scene storage has not stored yet: a scene just created (a split, a new scene)
 * appears in the manuscript before its creation reaches storage. */
const CREATED_RETRY_MS = 100
/** How long a cross-scene selection must stay still before its size is announced. */
const ANNOUNCE_MS = 500
/** The band at the top and bottom of the view where a drag scrolls it, and the fastest it
 * scrolls, in px per frame. */
const DRAG_EDGE = 40
const DRAG_SPEED = 40

interface Slot {
	id: SceneId
	el: HTMLDivElement
	/** Position in `slots`. */
	index: number
	scene: SceneView | null
	/** A document acquired and not yet mounted. */
	pending: SceneDoc | null
	loading: Promise<void> | null
	/** Not loaded again before this time (after a failed load). */
	retryAt: number
	unreadable: boolean
	removed: boolean
}

const FORMAT_SHORTCUTS = [
	['format.bold', 'toggleStrong'],
	['format.italic', 'toggleEm'],
	['format.underline', 'toggleUnderline'],
	['format.strike', 'toggleStrike'],
] as const

/** The mark each text style command toggles, for a selection that spans scenes. */
const MARK_COMMANDS: Partial<Record<EditorCommand, string>> = {
	toggleEm: 'em',
	toggleStrong: 'strong',
	toggleUnderline: 'underline',
	toggleStrike: 'strike',
}

const nextFrame = () =>
	new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

export function createEditorPane(host: HTMLElement, deps: EditorPaneDeps): EditorPane {
	const { paneId, profile, project, scenes, undo, navigator, storage } = deps
	const doc = host.ownerDocument
	const win = doc.defaultView

	const scroller = doc.createElement('div')
	scroller.className = 'fj-editor'
	if (!nativeAnchoring()) scroller.classList.add('manual-anchor')
	scroller.setAttribute('role', 'feed')
	scroller.setAttribute('aria-label', t('editor.manuscript'))
	const column = doc.createElement('div')
	column.className = 'fj-editor__column'
	scroller.append(column)
	host.append(scroller)

	const heights = new Heights(profile, (id) => project.stats(id), measureLayout(column))
	let width = scroller.clientWidth

	let slots: Slot[] = []
	const slotById = new Map<SceneId, Slot>()
	const headings = new Map<NodeId, HTMLElement>()
	let order: string[] = [] // ids of the column's children, in order
	const mounted = new Set<Slot>()

	let destroyed = false
	let caretScene: SceneId | null = null
	let focused = false
	let jumpTarget: Slot | null = null
	/** Counts jumps, so that a jump still waiting for its scene gives way to a later one. */
	let jumps = 0
	let lastAnchor: Anchor | null = null
	let lastViewport = ''
	let lastFormat: FormatState | null = null
	let reportTimer: ReturnType<typeof setTimeout> | null = null
	let pumpScheduled = false
	let historyChain: Promise<void> = Promise.resolve()
	/** A selection whose ends are in different scenes (selection/cross.ts), or null. */
	let cross: ProjectSelection | null = null
	/** While a mark command changes a cross-scene selection's text, the selection stays. */
	let keepCross = false
	/** The horizontal position Up and Down keep while they move a cross-scene selection. */
	let goalX: number | null = null
	/** While above zero, a change to a cross-scene selection is being stored and the writer's
	 * input is held back. */
	let busy = 0
	/** Movement keys that load scenes run one at a time, in order. */
	let moveChain: Promise<void> = Promise.resolve()
	/** Scenes kept mounted while a cross-scene operation waits for them. */
	const held = new Map<SceneId, number>()
	const listeners = new Set<(e: EditorEvent) => void>()
	const outsideSources = new Map<
		string,
		{ className: string; ranges: ReadonlyMap<SceneId, readonly TextRange[]> }
	>()

	const emit = (event: EditorEvent) => {
		for (const listener of [...listeners]) listener(event)
	}

	// ---------------------------------------------------------------- geometry and the plan

	const plan = (): Plan =>
		planWindow(
			slots.length,
			(i) => (slots[i] as Slot).el.offsetTop,
			(i) => {
				const el = (slots[i] as Slot).el
				return el.offsetTop + el.offsetHeight
			},
			scroller.scrollTop - column.offsetTop,
			scroller.clientHeight,
		)

	const isPinned = (slot: Slot): boolean => {
		if (slot.id === caretScene || held.has(slot.id)) return true
		if (cross && (slot.id === cross.anchor.sceneId || slot.id === cross.head.sceneId)) return true
		const active = doc.activeElement
		if (active && slot.el.contains(active)) return true
		return slot.scene?.view.composing === true
	}

	// ---------------------------------------------------------------- mounting

	const hooksFor = (slot: Slot): SceneHooks => ({
		lang: project.meta().lang,
		label: project.node(slot.id)?.title.trim() || t('editor.untitledScene'),
		placeholder: t('editor.emptyScene'),
		outside: () => outsideOf(slot.id),
		onTransaction,
		onKey,
		onHistory: (redo) => history(redo),
	})

	const showUnreadable = (slot: Slot, error: SceneDocError) => {
		slot.unreadable = true
		const message = doc.createElement('p')
		message.className = 'slot__unreadable'
		message.textContent = t(
			error.code === 'newer-schema' ? 'editor.unreadable.newer' : 'editor.unreadable.corrupt',
		)
		slot.el.append(message)
	}

	/** Mounts the slot's editor if its document is in memory; starts loading it otherwise.
	 * Returns whether the slot is now showing its scene (or why it cannot). */
	const mountNow = (slot: Slot): boolean => {
		if (slot.scene || slot.unreadable) return true
		if (slot.removed || destroyed) return false
		const sceneDoc = slot.pending ?? scenes.acquireNow(slot.id)
		slot.pending = null
		if (!sceneDoc) {
			requestLoad(slot)
			return false
		}
		slot.el.style.height = ''
		slot.el.classList.remove('slot--unmounted')
		try {
			slot.scene = createSceneView(slot.el, sceneDoc, profile, scenes, hooksFor(slot))
			mounted.add(slot)
			if (cross) syncCross(slot)
		} catch (error) {
			scenes.release(slot.id)
			if (!(error instanceof SceneDocError)) throw error
			showUnreadable(slot, error)
		}
		return true
	}

	const unmount = (slot: Slot) => {
		if (slot.pending) {
			scenes.release(slot.id)
			slot.pending = null
		}
		if (!slot.scene) return
		const height = slot.el.offsetHeight
		heights.remember(slot.id, height)
		slot.scene.destroy()
		slot.scene = null
		mounted.delete(slot)
		scenes.release(slot.id)
		slot.el.style.height = `${height}px`
		slot.el.classList.add('slot--unmounted')
	}

	/** Holds the slot's top edge still while change runs. */
	const holdTop = (slot: Slot, change: () => void) => {
		const anchor = anchorOf(scroller, slot.el)
		change()
		restoreAnchor(scroller, anchor)
	}

	function requestLoad(slot: Slot) {
		if (slot.loading || Date.now() < slot.retryAt) return
		const loading = scenes.acquire(slot.id).then(
			(sceneDoc) => {
				slot.loading = null
				if (destroyed || slot.removed || slot.scene || slot.unreadable) {
					scenes.release(slot.id)
					return
				}
				if (slot.pending) scenes.release(slot.id)
				else slot.pending = sceneDoc
				if (slot === jumpTarget) holdTop(slot, () => mountNow(slot))
				else if (inSpan(plan().visible, slot.index) || isPinned(slot)) {
					// Visible, or focused while it loaded (feed navigation to a far slot).
					keepAnchor(scroller, () => mountNow(slot))
				}
				update()
			},
			(error: unknown) => {
				slot.loading = null
				const created = (error as { code?: unknown } | null)?.code === 'not-found'
				const wait = created ? CREATED_RETRY_MS : RETRY_MS
				slot.retryAt = Date.now() + wait
				// Loaded again then if it is still wanted, without waiting for a scroll.
				scheduleRetry(wait)
			},
		)
		slot.loading = loading
	}

	let retryTimer: ReturnType<typeof setTimeout> | null = null
	let retryDue = 0
	function scheduleRetry(wait: number) {
		if (destroyed) return
		const due = Date.now() + wait
		if (retryTimer !== null) {
			if (retryDue <= due) return
			clearTimeout(retryTimer)
		}
		retryDue = due
		retryTimer = setTimeout(() => {
			retryTimer = null
			update()
		}, wait)
	}

	/** Mounts the visible scenes now, unmounts those outside the window, prefetches, and leaves
	 * the margin to the frame pump. */
	function update() {
		if (destroyed) return
		// Mounting replaces estimated heights with real ones and the anchor then moves the scroll
		// position, which can move a slot across the window's edge: plan again until nothing
		// changes (in practice one or two passes).
		let current = plan()
		for (let pass = 0; pass < 3; pass++) {
			const { visible } = current
			const leaving = outside(
				current,
				[...mounted].map((slot) => slot.index),
				(i) => isPinned(slots[i] as Slot),
			)
			const entering: Slot[] = []
			for (let i = visible.first; i <= visible.last; i++) {
				const slot = slots[i] as Slot
				const waiting = slot.loading || Date.now() < slot.retryAt
				if (!slot.scene && !slot.unreadable && !waiting) entering.push(slot)
			}
			if (!entering.length && !leaving.length) break
			keepAnchor(scroller, () => {
				for (const slot of entering) mountNow(slot)
				for (const i of leaving) unmount(slots[i] as Slot)
			})
			current = plan()
		}
		const { visible, window, prefetch } = current
		const wanted: SceneId[] = []
		for (let i = prefetch.first; i <= prefetch.last; i++) {
			const slot = slots[i] as Slot
			if (!slot.scene && !slot.unreadable) wanted.push(slot.id)
		}
		if (wanted.length) scenes.prefetch(wanted)

		for (const slot of slots) {
			if (slot.pending && !inSpan(window, slot.index)) unmount(slot)
		}
		lastAnchor = captureAnchor(scroller)
		schedulePump()

		const first = slots[visible.first]
		const last = slots[visible.last]
		if (first && last) {
			const key = `${first.id}\n${last.id}`
			if (key !== lastViewport) {
				lastViewport = key
				emit({ type: 'viewport', first: first.id, last: last.id })
			}
		}
	}

	/** Mounts one margin scene per frame, nearest to the viewport first. */
	function schedulePump() {
		if (pumpScheduled || destroyed) return
		pumpScheduled = true
		requestAnimationFrame(pump)
	}

	function pump() {
		pumpScheduled = false
		if (destroyed) return
		const current = plan()
		for (const i of missing(current, (j) => {
			const slot = slots[j] as Slot
			return slot.scene !== null || slot.unreadable
		})) {
			const slot = slots[i] as Slot
			if (slot.loading) continue
			if (slot.pending || scenes.has(slot.id)) {
				keepAnchor(scroller, () => mountNow(slot))
				// The real height can move another slot out of the window; update prunes it and
				// schedules the next pump.
				update()
				return
			}
			requestLoad(slot)
		}
	}

	// ---------------------------------------------------------------- structure

	const newSlot = (id: SceneId): Slot => {
		const el = doc.createElement('div')
		el.className = 'slot slot--unmounted'
		el.setAttribute('role', 'article')
		el.dataset.sceneId = id
		el.tabIndex = -1
		el.style.height = `${heights.of(id)}px`
		return {
			id,
			el,
			index: -1,
			scene: null,
			pending: null,
			loading: null,
			retryAt: 0,
			unreadable: false,
			removed: false,
		}
	}

	const newHeading = (id: NodeId): HTMLElement => {
		const el = doc.createElement('h2')
		el.className = 'folder-title'
		el.dataset.nodeId = id
		// A feed may only contain articles; each article's label carries its folder path.
		el.setAttribute('aria-hidden', 'true')
		return el
	}

	const elementOf = (item: Item): HTMLElement =>
		item.kind === 'scene'
			? (slotById.get(item.id) as Slot).el
			: (headings.get(item.id) as HTMLElement)

	function resync() {
		const items = manuscriptItems(project)
		const nextIds = items.map((item) => item.id)
		const keep = new Set(nextIds)
		keepAnchor(scroller, () => {
			for (const [id, slot] of slotById) {
				if (keep.has(id)) continue
				unmount(slot)
				slot.removed = true
				slot.el.remove()
				slotById.delete(id)
				if (caretScene === id) {
					caretScene = null
					emit({ type: 'selection', selection: null })
				}
			}
			for (const [id, el] of headings) {
				if (keep.has(id)) continue
				el.remove()
				headings.delete(id)
			}
			const nextSlots: Slot[] = []
			for (const item of items) {
				if (item.kind === 'scene') {
					let slot = slotById.get(item.id)
					if (!slot) {
						slot = newSlot(item.id)
						slotById.set(item.id, slot)
					}
					if (slot.el.getAttribute('aria-label') !== item.label) {
						slot.el.setAttribute('aria-label', item.label)
					}
					slot.scene?.view.dom.setAttribute('aria-label', item.title)
					slot.index = nextSlots.length
					nextSlots.push(slot)
				} else {
					let el = headings.get(item.id)
					if (!el) {
						el = newHeading(item.id)
						headings.set(item.id, el)
					}
					if (el.textContent !== item.title) el.textContent = item.title
					el.dataset.depth = String(item.depth)
				}
			}
			const pinned = new Set(slots.filter((slot) => isPinned(slot)).map((slot) => slot.id))
			const move = idsToMove(order, nextIds, pinned)
			let next: Element | null = null
			for (let i = items.length - 1; i >= 0; i--) {
				const item = items[i] as Item
				const el = elementOf(item)
				if (move.has(item.id)) column.insertBefore(el, next)
				next = el
			}
			order = nextIds
			slots = nextSlots
		})
		update()
	}

	// ---------------------------------------------------------------- selection and events

	const caretSlot = (): Slot | null => {
		const slot = caretScene ? slotById.get(caretScene) : undefined
		return slot?.scene ? slot : null
	}

	const editorFocused = (): boolean => {
		const active = doc.activeElement
		return active?.classList.contains('ProseMirror') === true && column.contains(active)
	}

	const selectionOf = (slot: Slot | null): ProjectSelection | null => {
		if (!slot?.scene) return null
		const { doc: pmDoc, selection } = slot.scene.view.state
		return {
			anchor: { sceneId: slot.id, offset: offsetAtPos(pmDoc, selection.anchor) },
			head: { sceneId: slot.id, offset: offsetAtPos(pmDoc, selection.head) },
		}
	}

	const emitFormat = () => {
		const state = pane.formatState()
		if (lastFormat && sameFormat(lastFormat, state)) return
		lastFormat = state
		emit({ type: 'format', state })
	}

	const reportNow = () => {
		const selection = selectionOf(caretSlot())
		if (selection) navigator.report(paneId, selection.head)
	}

	const scheduleReport = () => {
		if (reportTimer) return
		reportTimer = setTimeout(() => {
			reportTimer = null
			reportNow()
		}, REPORT_MS)
	}

	/** Sends a report that is waiting for its delay now. What reads the position next (a shortcut,
	 * a button) must see the caret as it is, not as it was up to REPORT_MS ago. */
	const flushReport = () => {
		if (!reportTimer) return
		clearTimeout(reportTimer)
		reportTimer = null
		const selection = selectionOf(caretSlot())
		if (selection) navigator.report(paneId, selection.head)
	}
	const flushBeforeShortcut = (event: KeyboardEvent) => {
		if (event.ctrlKey || event.metaKey || event.altKey) flushReport()
	}

	function onTransaction(scene: SceneView, tr: Transaction) {
		if (scene.view.hasFocus()) caretScene = scene.sceneId
		if (cross && tr.docChanged && partFor(scene.sceneId)) {
			// The offsets no longer hold, unless only marks changed.
			const slot = slotById.get(scene.sceneId)
			if (keepCross && slot) syncCross(slot)
			else clearCross()
		}
		if (scene.sceneId !== caretScene) return
		if (!tr.selectionSet && !tr.docChanged) return
		if (listeners.size) {
			emit({ type: 'selection', selection: pane.selection() })
			emitFormat()
		}
		scheduleReport()
		if (tr.scrolledIntoView && keyboardInset() > 0) revealCaret(scene, false)
	}

	function onKey(scene: SceneView, event: KeyboardEvent): boolean {
		// While a change is being stored, every key waits (the browser's default is prevented).
		if (busy) return true
		const slot = slotById.get(scene.sceneId)
		if (slot && onCrossKey(slot, scene.view, event)) return true
		if (matchesShortcut(event, 'edit.undo')) {
			history(false)
			return true
		}
		if (matchesShortcut(event, 'edit.redo')) {
			history(true)
			return true
		}
		for (const [id, command] of FORMAT_SHORTCUTS) {
			if (matchesShortcut(event, id)) {
				pane.run(command)
				return true
			}
		}
		return false
	}

	/** Undo or redo through the coordinator, one at a time, revealing the place that changed. */
	function history(redo: boolean) {
		historyChain = historyChain
			.then(async () => {
				const pos = await (redo ? undo.redo() : undo.undo())
				if (pos && !destroyed) await pane.jumpTo(pos, { focus: true })
			})
			// Report and go on: one failed step must not stop later undos.
			.catch((error: unknown) => console.error(error))
	}

	/** Scrolls the caret into the part of the viewport the keyboard does not cover. With force,
	 * a caret outside it is put at REVEAL_AT of the viewport's height. */
	function revealCaret(scene: SceneView, force: boolean) {
		const view = scene.view
		let rect: { top: number; bottom: number }
		try {
			rect = view.coordsAtPos(view.state.selection.head)
		} catch {
			return
		}
		const box = scroller.getBoundingClientRect()
		const bottom = Math.min(
			box.bottom,
			(doc.defaultView?.innerHeight ?? box.bottom) - keyboardInset(),
		)
		const height = Math.max(1, bottom - box.top)
		if (rect.top >= box.top && rect.bottom <= bottom) return
		if (force) scroller.scrollTop += rect.top - (box.top + height * REVEAL_AT)
		else if (rect.bottom > bottom)
			scroller.scrollTop += rect.bottom - bottom + heights.layout.lineHeight
		else scroller.scrollTop += rect.top - box.top - heights.layout.lineHeight
	}

	const outsideOf = (sceneId: SceneId): OutsideRanges[] => {
		const out: OutsideRanges[] = []
		for (const { className, ranges } of outsideSources.values()) {
			const list = ranges.get(sceneId)
			if (list?.length) out.push({ className, ranges: list })
		}
		return out
	}

	// ---------------------------------------------------------------- selections across scenes

	const indexOf = (sceneId: SceneId) => slotById.get(sceneId)?.index ?? -1
	const sceneIds = () => slots.map((slot) => slot.id)
	const editDeps = { scenes, undo, profile }

	const edgeOf = (pmDoc: PMNode, dir: 1 | -1): number =>
		(dir > 0 ? Selection.atEnd(pmDoc) : Selection.atStart(pmDoc)).head

	const slotAt = (el: Element | null): Slot | undefined => {
		const slotEl = el?.closest<HTMLElement>('.slot')
		return slotEl?.dataset.sceneId ? slotById.get(slotEl.dataset.sceneId) : undefined
	}

	/** The scene's document when it is in memory: the editor's if mounted, else the store's. */
	const docNow = (sceneId: SceneId): PMNode | null => {
		const view = slotById.get(sceneId)?.scene?.view
		if (view) return view.state.doc
		if (!scenes.has(sceneId)) return null
		const scene = scenes.acquireNow(sceneId)
		if (!scene) return null
		try {
			return docFromYdoc(scene.ydoc, profile)
		} catch {
			return null
		} finally {
			scenes.release(sceneId)
		}
	}

	/** The scene's part of the cross-scene selection, or null when the selection misses it. */
	const partFor = (sceneId: SceneId) => {
		if (!cross) return null
		const [start, end] = ordered(cross, indexOf)
		const i = indexOf(sceneId)
		const first = indexOf(start.sceneId)
		const last = indexOf(end.sceneId)
		if (i < 0 || i < first || i > last) return null
		return { from: i === first ? start.offset : null, to: i === last ? end.offset : null }
	}

	/** Draws the selection's part in a mounted scene. */
	function syncCross(slot: Slot) {
		const view = slot.scene?.view
		if (!view) return
		const part = partFor(slot.id)
		const want: CrossRange = part ? rangeIn(view.state.doc, part) : null
		const have = crossKey.getState(view.state) ?? null
		if (!sameRange(want, have)) view.dispatch(view.state.tr.setMeta(crossKey, want))
	}

	// The size of a cross-scene selection, announced once it stops changing.
	const live = doc.createElement('div')
	live.className = 'fj-editor__live'
	live.setAttribute('role', 'status')
	host.append(live)
	let announceTimer: ReturnType<typeof setTimeout> | null = null

	function announceCross() {
		if (announceTimer) clearTimeout(announceTimer)
		announceTimer = setTimeout(() => {
			announceTimer = null
			if (!cross) return
			const parts = partsOf(cross, sceneIds(), indexOf)
			let words = 0
			for (const { sceneId, part } of parts) {
				const pmDoc = part.from === null && part.to === null ? null : docNow(sceneId)
				if (!pmDoc) {
					words += project.stats(sceneId).words
					continue
				}
				const fragment = partOf(pmDoc, part)
				words += countWords(fragment.textBetween(0, fragment.size, '\n'))
			}
			const values = { scenes: parts.length, words: words.toLocaleString(project.meta().lang) }
			live.textContent = t(
				words === 1 ? 'editor.selection.cross.one' : 'editor.selection.cross',
				values,
			)
		}, ANNOUNCE_MS)
	}

	/** Sets a selection whose ends are in different scenes, or hands one inside a scene to that
	 * scene's editor. The ends' scenes must be mounted. With focus, the head's editor takes focus
	 * with its caret at the head, so that the keys come to the pane where the selection ends. */
	function setCross(next: ProjectSelection, focus: boolean) {
		if (!isCross(next)) {
			clearCross()
			const slot = slotById.get(next.head.sceneId)
			const view = slot?.scene?.view
			if (!slot || !view) return
			const pmDoc = view.state.doc
			caretScene = slot.id
			view.dispatch(
				view.state.tr.setSelection(
					TextSelection.between(
						pmDoc.resolve(posAtOffset(pmDoc, next.anchor.offset)),
						pmDoc.resolve(posAtOffset(pmDoc, next.head.offset)),
					),
				),
			)
			if (focus) view.focus()
			return
		}
		cross = next
		scroller.classList.add('xsel-on')
		for (const slot of mounted) syncCross(slot)
		const slot = slotById.get(next.head.sceneId)
		const view = slot?.scene?.view
		if (slot && view && focus) {
			const pmDoc = view.state.doc
			caretScene = slot.id
			view.dispatch(
				view.state.tr.setSelection(
					TextSelection.create(pmDoc, posAtOffset(pmDoc, next.head.offset)),
				),
			)
			view.focus()
		}
		announceCross()
		emit({ type: 'selection', selection: next })
		update()
	}

	function clearCross() {
		if (!cross) return
		cross = null
		goalX = null
		scroller.classList.remove('xsel-on')
		for (const slot of mounted) syncCross(slot)
		emit({ type: 'selection', selection: pane.selection() })
	}

	/** Mounts the slots' editors, loading their scenes if needed, keeps them mounted while fn
	 * runs, and returns what fn returns; null when a scene cannot be shown. */
	async function withMounted<T>(targets: Slot[], fn: () => T): Promise<T | null> {
		for (const slot of targets) held.set(slot.id, (held.get(slot.id) ?? 0) + 1)
		try {
			for (const slot of targets) {
				if (!slot.scene) keepAnchor(scroller, () => mountNow(slot))
				while (!slot.scene && slot.loading && !slot.removed && !destroyed) {
					await slot.loading
					if (!slot.scene) keepAnchor(scroller, () => mountNow(slot))
				}
			}
			if (destroyed || targets.some((slot) => !slot.scene)) return null
			return fn()
		} finally {
			for (const slot of targets) {
				const count = (held.get(slot.id) ?? 1) - 1
				if (count > 0) held.set(slot.id, count)
				else held.delete(slot.id)
			}
		}
	}

	const viewOf = (slot: Slot) => (slot.scene as SceneView).view

	/** Scrolls so that pos is inside the view with a line to spare. */
	function revealPos(view: EditorView, pos: number) {
		let rect: { top: number; bottom: number }
		try {
			rect = view.coordsAtPos(pos)
		} catch {
			return
		}
		const box = scroller.getBoundingClientRect()
		const line = heights.layout.lineHeight
		if (rect.bottom > box.bottom - line) scroller.scrollTop += rect.bottom - box.bottom + line
		else if (rect.top < box.top + line) scroller.scrollTop -= box.top - rect.top + line
		else return
		update()
	}

	/** True when pos is on the scene's first line (dir -1) or its last (dir 1). */
	function onEdgeLine(view: EditorView, pos: number, dir: 1 | -1): boolean {
		const here = view.coordsAtPos(pos)
		const edge = view.coordsAtPos(edgeOf(view.state.doc, dir))
		const half = heights.layout.lineHeight / 2
		return dir > 0 ? here.bottom > edge.bottom - half : here.top < edge.top + half
	}

	/** The position on the next line up or down at x, inside the scene; null when there is none.
	 * The line must be on screen. */
	function lineMove(view: EditorView, pos: number, dir: 1 | -1, x: number): number | null {
		const here = view.coordsAtPos(pos)
		const line = heights.layout.lineHeight
		for (const step of [0.5, 1, 1.5, 2.5, 4]) {
			const y = dir > 0 ? here.bottom + step * line : here.top - step * line
			const hit = view.posAtCoords({ left: x, top: y })
			if (!hit || (dir > 0 ? hit.pos <= pos : hit.pos >= pos)) continue
			const top = view.coordsAtPos(hit.pos).top
			if (dir > 0 ? top > here.top + 1 : top < here.top - 1) return hit.pos
		}
		return null
	}

	/** Where a caret entering the slot's scene from a neighbour lands: on its first or last line at
	 * the goal's horizontal position, after or before its first or last word, or at its edge. */
	function entering(slot: Slot, dir: 1 | -1, unit: Motion['unit'], goal: number | null) {
		return withMounted([slot], (): Position => {
			const view = viewOf(slot)
			const pmDoc = view.state.doc
			let pos = edgeOf(pmDoc, dir > 0 ? -1 : 1)
			revealPos(view, pos)
			if (unit === 'word') pos = wordStep(pmDoc, pos, dir) ?? pos
			else if (unit === 'line' && goal !== null) {
				const coords = view.coordsAtPos(pos)
				const hit = view.posAtCoords({ left: goal, top: (coords.top + coords.bottom) / 2 })
				if (hit) pos = hit.pos
			}
			return { sceneId: slot.id, offset: offsetAtPos(pmDoc, pos) }
		})
	}

	/** True when the motion takes the view's caret out of its scene into another; inside a scene
	 * the browser moves it. */
	function leavesScene(slot: Slot, view: EditorView, motion: Motion): boolean {
		if (!slots[slot.index + motion.dir]) return false
		const { selection, doc: pmDoc } = view.state
		if (!motion.extend && !selection.empty) return false
		switch (motion.unit) {
			case 'char':
				return selection.head === edgeOf(pmDoc, motion.dir)
			case 'word':
				return wordStep(pmDoc, selection.head, motion.dir) === null
			case 'line':
				return onEdgeLine(view, selection.head, motion.dir)
			default:
				return false
		}
	}

	/** Where the head lands after the motion, across scenes where it leaves its own. */
	async function moved(head: Position, motion: Motion): Promise<Position | null> {
		const { unit, dir } = motion
		if (unit !== 'line') goalX = null
		if (unit === 'document') {
			const target = dir > 0 ? slots[slots.length - 1] : slots[0]
			if (!target) return null
			return withMounted([target], () => {
				const view = viewOf(target)
				const pos = edgeOf(view.state.doc, dir)
				revealPos(view, pos)
				return { sceneId: target.id, offset: offsetAtPos(view.state.doc, pos) }
			})
		}
		const slot = slotById.get(head.sceneId)
		if (!slot) return null
		const view = await withMounted([slot], () => viewOf(slot))
		if (!view) return null
		const pmDoc = view.state.doc
		const pos = posAtOffset(pmDoc, head.offset)
		revealPos(view, pos)
		if (unit === 'page') return page(view, pos, dir)
		const at = (p: number): Position => ({ sceneId: slot.id, offset: offsetAtPos(pmDoc, p) })
		const neighbour = slots[slot.index + dir]
		switch (unit) {
			case 'char': {
				if (pos === edgeOf(pmDoc, dir))
					return neighbour ? entering(neighbour, dir, unit, null) : null
				const $next = pmDoc.resolve(Math.max(0, Math.min(pmDoc.content.size, pos + dir)))
				const found = Selection.findFrom($next, dir, true)
				return found ? at(found.head) : null
			}
			case 'word': {
				const next = wordStep(pmDoc, pos, dir)
				if (next !== null) return at(next)
				return neighbour ? entering(neighbour, dir, unit, null) : at(edgeOf(pmDoc, dir))
			}
			case 'line': {
				goalX ??= view.coordsAtPos(pos).left
				if (!onEdgeLine(view, pos, dir)) {
					const next = lineMove(view, pos, dir, goalX)
					if (next !== null) return at(next)
				}
				return neighbour ? entering(neighbour, dir, unit, goalX) : at(edgeOf(pmDoc, dir))
			}
			case 'lineboundary': {
				const coords = view.coordsAtPos(pos)
				const box = view.dom.getBoundingClientRect()
				const hit = view.posAtCoords({
					left: dir > 0 ? box.right - 1 : box.left + 1,
					top: (coords.top + coords.bottom) / 2,
				})
				return hit ? at(hit.pos) : null
			}
		}
		return null
	}

	/** Page Up and Page Down: the view scrolls by most of its height and the caret keeps its place
	 * on the screen, in whichever scene is there then. */
	async function page(view: EditorView, pos: number, dir: 1 | -1): Promise<Position | null> {
		const coords = view.coordsAtPos(pos)
		const box = scroller.getBoundingClientRect()
		const line = heights.layout.lineHeight
		const step = Math.max(line, scroller.clientHeight - 2 * line)
		const before = scroller.scrollTop
		scroller.scrollTop += dir * step
		update()
		// Where the caret was on the screen; at either end of the manuscript, the rest of the way.
		const rest = dir * step - (scroller.scrollTop - before)
		const y = Math.max(
			box.top + 2,
			Math.min(box.bottom - 2, (coords.top + coords.bottom) / 2 + rest),
		)
		const col = column.getBoundingClientRect()
		const x = Math.max(col.left + 20, Math.min(col.right - 20, coords.left))
		const slot = slotAt(doc.elementFromPoint(x, y))
		if (!slot) return null
		return withMounted([slot], () => {
			const target = viewOf(slot)
			const pmDoc = target.state.doc
			const hit = target.posAtCoords({ left: x, top: y })
			return { sceneId: slot.id, offset: offsetAtPos(pmDoc, hit ? hit.pos : edgeOf(pmDoc, dir)) }
		})
	}

	/** Puts the caret at pos and gives its editor focus, scrolling it into view. */
	async function placeCaret(pos: Position) {
		const slot = slotById.get(pos.sceneId)
		if (!slot) return
		await withMounted([slot], () => {
			const view = viewOf(slot)
			const pmDoc = view.state.doc
			const at = posAtOffset(pmDoc, pos.offset)
			caretScene = slot.id
			view.dispatch(view.state.tr.setSelection(TextSelection.near(pmDoc.resolve(at))))
			view.focus()
			revealPos(view, at)
		})
	}

	/** Runs keyboard work one press at a time: a press waits for the scene the one before loads. */
	function queue(work: () => Promise<void>) {
		moveChain = moveChain.then(work).catch((error: unknown) => console.error(error))
	}

	/** A movement key; true when the pane moves the caret rather than the browser. */
	function onMotion(slot: Slot, view: EditorView, motion: Motion): boolean {
		const sel = cross
		if (sel) {
			if (!motion.extend) {
				// The selection collapses to its end in the direction of travel.
				const [start, end] = ordered(sel, indexOf)
				clearCross()
				queue(() => placeCaret(motion.dir > 0 ? end : start))
				return true
			}
			queue(async () => {
				const head = await moved(sel.head, motion)
				if (head && cross === sel) setCross({ anchor: sel.anchor, head }, true)
			})
			return true
		}
		const own = motion.unit === 'page' || motion.unit === 'document'
		if (!own && !leavesScene(slot, view, motion)) {
			goalX = null
			return false
		}
		const { anchor, head } = selectionOf(slot) as ProjectSelection
		goalX = motion.unit === 'line' ? view.coordsAtPos(view.state.selection.head).left : null
		queue(async () => {
			const next = await moved(head, motion)
			if (!next) return
			if (motion.extend) {
				const ends = [slotById.get(anchor.sceneId), slotById.get(next.sceneId)]
				if (ends[0] && ends[1]) {
					await withMounted(ends as Slot[], () => setCross({ anchor, head: next }, true))
				}
			} else await placeCaret(next)
		})
		return true
	}

	/** Backspace at the very start of a scene and Delete at its very end move the caret into the
	 * neighbouring scene and delete nothing. */
	function onBoundaryDelete(slot: Slot, view: EditorView, dir: 1 | -1): boolean {
		const { selection, doc: pmDoc } = view.state
		if (!selection.empty || selection.head !== edgeOf(pmDoc, dir)) return false
		const next = slots[slot.index + dir]
		if (!next) return false
		queue(async () => {
			const target = await entering(next, dir, 'char', null)
			if (target) await placeCaret(target)
		})
		return true
	}

	/** Keys for selections across scenes and for scene boundaries; true when handled. */
	function onCrossKey(slot: Slot, view: EditorView, event: KeyboardEvent): boolean {
		if (matchesShortcut(event, 'edit.selectAll')) {
			selectAll(view)
			return true
		}
		const motion = motionOf(event, isApple())
		if (motion) return onMotion(slot, view, motion)
		const { key } = event
		const command = event.ctrlKey || event.metaKey
		if (cross) {
			if (key === 'Escape') {
				clearCross()
				return true
			}
			if (key === 'Backspace' || key === 'Delete') {
				void editCross(null)
				return true
			}
			if (key === 'Enter' && !command) {
				void editCross({ split: true })
				return true
			}
			if (!command && [...key].length === 1) {
				void editCross({ text: key })
				return true
			}
			return false
		}
		if (command || event.altKey) return false
		if (key === 'Backspace') return onBoundaryDelete(slot, view, -1)
		if (key === 'Delete') return onBoundaryDelete(slot, view, 1)
		return false
	}

	/** Select All: the scene holding the caret the first time, the whole manuscript the second. */
	function selectAll(view: EditorView) {
		const { selection, doc: pmDoc } = view.state
		const whole = selection.from <= edgeOf(pmDoc, -1) && selection.to >= edgeOf(pmDoc, 1)
		if (cross || whole) queue(selectManuscript)
		else selectSceneOf(view)
	}

	function selectSceneOf(view: EditorView) {
		clearCross()
		const pmDoc = view.state.doc
		view.dispatch(
			view.state.tr.setSelection(TextSelection.create(pmDoc, edgeOf(pmDoc, -1), edgeOf(pmDoc, 1))),
		)
		view.focus()
	}

	async function selectManuscript() {
		const first = slots[0]
		const last = slots[slots.length - 1]
		if (!first || !last) return
		await withMounted([first, last], () => {
			const lastDoc = viewOf(last).state.doc
			const sel = {
				anchor: { sceneId: first.id, offset: 0 },
				head: { sceneId: last.id, offset: offsetAtPos(lastDoc, edgeOf(lastDoc, 1)) },
			}
			if (isCross(sel)) setCross(sel, false)
			else selectSceneOf(viewOf(first))
		})
	}

	/** Holds back the writer's input while work stores a change. */
	async function hold(work: () => Promise<void>) {
		busy++
		scroller.classList.add('fj-editor--busy')
		try {
			await work()
		} catch (error) {
			console.error(error)
		} finally {
			busy--
			if (!busy) scroller.classList.remove('fj-editor--busy')
		}
	}

	/** Replaces the cross-scene selection (typing, deleting, cutting, pasting), after `before`
	 * (a cut's clipboard content) has settled. */
	function editCross(insert: Insert, before?: Promise<unknown>): Promise<void> {
		const sel = cross
		if (!sel) return Promise.resolve()
		const parts = partsOf(sel, sceneIds(), indexOf)
		clearCross()
		return hold(async () => {
			await before?.catch(() => {})
			const caret = await replaceParts(editDeps, parts, insert)
			if (caret) await placeCaret(caret)
		})
	}

	/** Toggles a mark on the cross-scene selection, which stays. */
	function markCross(type: MarkType): Promise<void> {
		const sel = cross
		if (!sel) return Promise.resolve()
		return hold(async () => {
			keepCross = true
			try {
				await toggleMarkParts(editDeps, partsOf(sel, sceneIds(), indexOf), type)
			} finally {
				keepCross = false
			}
		})
	}

	/** The clipboard content of parts: built here at once when every scene is in memory, else
	 * with the others read from storage. */
	function clipboardFor(parts: readonly Part[]): {
		now: { text: string; html: string } | null
		later: Promise<{ text: string; html: string }>
	} {
		const pieces = parts.map(({ sceneId, part }) => {
			const pmDoc = docNow(sceneId)
			return pmDoc ? pieceOf(partOf(pmDoc, part)) : null
		})
		if (pieces.every((piece) => piece !== null)) {
			const now = clipboardOf(pieces as ClipboardPiece[])
			return { now, later: Promise.resolve(now) }
		}
		const missing = parts.filter((_, i) => pieces[i] === null)
		const later = storage
			.clipboardContent(missing.map(({ sceneId, part }) => ({ sceneId, ...part })))
			.then((found) => {
				let next = 0
				return clipboardOf(pieces.map((piece) => piece ?? (found[next++] as ClipboardPiece)))
			})
		return { now: null, later }
	}

	/** Writes content to the system clipboard when it is ready (after the copy event). */
	function writeLater(content: Promise<{ text: string; html: string }>) {
		const clipboard = win?.navigator.clipboard
		if (!clipboard) return
		const Item = win && 'ClipboardItem' in win ? win.ClipboardItem : undefined
		const blob = (type: 'text/plain' | 'text/html') =>
			content.then((c) => new Blob([type === 'text/plain' ? c.text : c.html], { type }))
		const written = Item
			? clipboard.write([
					new Item({ 'text/plain': blob('text/plain'), 'text/html': blob('text/html') }),
				])
			: content.then((c) => clipboard.writeText(c.text))
		written.catch((error: unknown) => console.error(error))
	}

	// ---------------------------------------------------------------- listeners

	const onScroll = () => update()
	scroller.addEventListener('scroll', onScroll, { passive: true })

	const onFocusIn = (event: FocusEvent) => {
		const target = event.target as Element
		const slotEl = target.closest('.slot') as HTMLElement | null
		const slot = slotEl?.dataset.sceneId ? slotById.get(slotEl.dataset.sceneId) : undefined
		if (slot && target === slot.el && !slot.scene) {
			// Focusing an unmounted slot (feed navigation) mounts it; focus stays on the slot.
			keepAnchor(scroller, () => mountNow(slot))
		}
		if (target.classList.contains('ProseMirror') && slot) {
			caretScene = slot.id
			if (!focused) {
				focused = true
				showBar(true)
				emit({ type: 'focus' })
			}
			if (listeners.size) emit({ type: 'selection', selection: pane.selection() })
			emitFormat()
		}
	}
	const onFocusOut = (event: FocusEvent) => {
		const next = event.relatedTarget as Element | null
		if (next?.classList.contains('ProseMirror') && column.contains(next)) return
		showBar(next !== null && bar.contains(next))
		if (focused) {
			focused = false
			emit({ type: 'blur' })
			emitFormat()
		}
	}
	scroller.addEventListener('focusin', onFocusIn)
	scroller.addEventListener('focusout', flushReport)
	scroller.addEventListener('focusout', onFocusOut)

	// Copy, cut and paste, before the editors' own handlers (capture phase). Copying inside one
	// scene writes the same formats, so that provenance survives a paste anywhere in the app.
	const onCopy = (event: ClipboardEvent) => {
		const stop = () => {
			event.preventDefault()
			event.stopPropagation()
		}
		if (busy) return stop()
		const cut = event.type === 'cut'
		const sel = cross
		if (!sel) {
			const view = caretSlot()?.scene?.view
			if (!view || !event.clipboardData || !view.dom.contains(event.target as Node)) return
			const { selection } = view.state
			if (selection.empty) return
			const { text, html } = clipboardOf([pieceOf(selection.content().content)])
			stop()
			event.clipboardData.setData('text/plain', text)
			event.clipboardData.setData('text/html', html)
			if (cut)
				view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'))
			return
		}
		stop()
		const { now, later } = clipboardFor(partsOf(sel, sceneIds(), indexOf))
		if (now && event.clipboardData) {
			event.clipboardData.setData('text/plain', now.text)
			event.clipboardData.setData('text/html', now.html)
		} else writeLater(later)
		if (cut) void editCross(null, later)
	}
	const onPaste = (event: ClipboardEvent) => {
		if (!busy && (!cross || !event.clipboardData)) return
		event.preventDefault()
		event.stopPropagation()
		if (busy || !event.clipboardData) return
		const slice = sliceFromClipboard(event.clipboardData, profile.schema, doc)
		void editCross(slice ? { slice } : null)
	}
	// Input that comes without a key press (a phone's keyboard, dictation), and drops.
	const onBeforeInput = (event: InputEvent) => {
		const type = event.inputType
		if (!busy && (!cross || type === 'historyUndo' || type === 'historyRedo')) return
		event.preventDefault()
		event.stopPropagation()
		if (busy) return
		if (type.startsWith('delete')) void editCross(null)
		else if (type === 'insertParagraph' || type === 'insertLineBreak')
			void editCross({ split: true })
		else if (event.data && (type === 'insertText' || type === 'insertReplacementText')) {
			void editCross({ text: event.data })
		}
	}
	const onDrop = (event: DragEvent) => {
		if (!busy) return
		event.preventDefault()
		event.stopPropagation()
	}
	scroller.addEventListener('copy', onCopy, true)
	scroller.addEventListener('cut', onCopy, true)
	scroller.addEventListener('paste', onPaste, true)
	scroller.addEventListener('beforeinput', onBeforeInput, true)
	scroller.addEventListener('drop', onDrop, true)

	// The mouse: Shift with a click, and dragging from one scene into another, extend the
	// selection across scenes; dragging near the top or bottom edge scrolls. On touch the system's
	// selection stays inside one scene.
	let pointerType = 'mouse'
	let drag: { from: SceneId; x: number; y: number; frame: number | null } | null = null

	const onPointerDown = (event: PointerEvent) => {
		pointerType = event.pointerType
		if (event.button !== 0 || event.target === scroller) return
		if (event.shiftKey && pointerType === 'mouse') return
		clearCross()
		const slot = slotAt(event.target as Element)
		if (pointerType === 'mouse' && slot?.scene) {
			drag = { from: slot.id, x: event.clientX, y: event.clientY, frame: null }
			doc.addEventListener('pointermove', onDragMove, true)
			doc.addEventListener('pointerup', endDrag, true)
			doc.addEventListener('pointercancel', endDrag, true)
		}
	}
	const onMouseDown = (event: MouseEvent) => {
		if (event.button !== 0 || !event.shiftKey || pointerType !== 'mouse') return
		const slot = slotAt(event.target as Element)
		const view = slot?.scene?.view
		const anchor = cross?.anchor ?? selectionOf(caretSlot())?.anchor
		if (!slot || !view || !anchor || (!cross && anchor.sceneId === slot.id)) return
		const hit = view.posAtCoords({ left: event.clientX, top: event.clientY })
		if (!hit) return
		event.preventDefault()
		event.stopPropagation()
		const head = { sceneId: slot.id, offset: offsetAtPos(view.state.doc, hit.pos) }
		setCross({ anchor, head }, true)
	}
	const onDragMove = (event: PointerEvent) => {
		if (!drag) return
		if (!(event.buttons & 1)) return endDrag()
		drag.x = event.clientX
		drag.y = event.clientY
		dragTo()
		drag.frame ??= requestAnimationFrame(dragScroll)
	}
	function endDrag() {
		if (drag?.frame) cancelAnimationFrame(drag.frame)
		drag = null
		doc.removeEventListener('pointermove', onDragMove, true)
		doc.removeEventListener('pointerup', endDrag, true)
		doc.removeEventListener('pointercancel', endDrag, true)
	}
	/** Extends the selection to the point under the pointer, when that is in another scene. */
	function dragTo() {
		if (!drag) return
		const box = scroller.getBoundingClientRect()
		const col = column.getBoundingClientRect()
		const x = Math.max(col.left + 20, Math.min(col.right - 20, drag.x))
		const y = Math.max(box.top + 2, Math.min(box.bottom - 2, drag.y))
		const from = slotById.get(drag.from)
		const slot = slotAt(doc.elementFromPoint(x, y))
		if (!from?.scene || !slot) return
		if (slot === from) return clearCross()
		const view = slot.scene?.view
		if (!view) return
		const anchor = cross?.anchor ?? selectionOf(from)?.anchor
		if (!anchor) return
		const hit = view.posAtCoords({ left: x, top: y })
		const pos = hit ? hit.pos : edgeOf(view.state.doc, slot.index > from.index ? -1 : 1)
		const head = { sceneId: slot.id, offset: offsetAtPos(view.state.doc, pos) }
		if (cross && cross.head.sceneId === head.sceneId && cross.head.offset === head.offset) return
		setCross({ anchor, head }, false)
	}
	/** While the pointer is near the top or bottom edge, scrolls a little each frame. */
	function dragScroll() {
		if (!drag) return
		drag.frame = null
		const box = scroller.getBoundingClientRect()
		const over =
			drag.y < box.top + DRAG_EDGE
				? drag.y - (box.top + DRAG_EDGE)
				: drag.y > box.bottom - DRAG_EDGE
					? drag.y - (box.bottom - DRAG_EDGE)
					: 0
		if (over === 0) return
		const before = scroller.scrollTop
		scroller.scrollTop += Math.sign(over) * Math.min(DRAG_SPEED, Math.max(2, Math.abs(over) / 2))
		if (scroller.scrollTop === before) return
		update()
		dragTo()
		drag.frame = requestAnimationFrame(dragScroll)
	}
	scroller.addEventListener('pointerdown', onPointerDown, true)
	scroller.addEventListener('mousedown', onMouseDown, true)

	// On touch, the selection menu: "Select scene" and "Select all", while an editor has focus.
	const bar = doc.createElement('div')
	bar.className = 'fj-editor__selectbar'
	bar.setAttribute('role', 'toolbar')
	bar.setAttribute('aria-label', t('editor.selectionMenu'))
	bar.hidden = true
	const barActions = [
		[
			'editor.selectScene',
			() => {
				const view = caretSlot()?.scene?.view
				if (view) selectSceneOf(view)
			},
		],
		['editor.selectAll', () => queue(selectManuscript)],
	] as const
	for (const [label, action] of barActions) {
		const button = doc.createElement('button')
		button.type = 'button'
		button.className = 'fj-editor__selectbar-button'
		button.textContent = t(label)
		// The editor keeps focus, and with it the keyboard.
		button.addEventListener('pointerdown', (event) => event.preventDefault())
		button.addEventListener('mousedown', (event) => event.preventDefault())
		button.addEventListener('click', action)
		bar.append(button)
	}
	host.append(bar)
	const showBar = (show: boolean) => {
		bar.hidden = !(show && isTouch())
		bar.style.bottom = `${keyboardInset() + 8}px`
	}

	// Undo and redo when focus is on the page or in this pane but not in a text field (after a
	// click on the background). Editors handle their own keys first and prevent the default, so
	// with several panes the first listener to act stops the others.
	const onWindowKey = (event: KeyboardEvent) => {
		if (event.defaultPrevented) return
		const active = doc.activeElement as HTMLElement | null
		if (active && active !== doc.body && !scroller.contains(active)) return
		if (active?.isContentEditable) return
		const redo = matchesShortcut(event, 'edit.redo')
		if (!redo && !matchesShortcut(event, 'edit.undo')) return
		event.preventDefault()
		history(redo)
	}
	win?.addEventListener('keydown', onWindowKey)
	// Capture phase: before a shortcut's handler or a button's click reads navigator.current().
	doc.addEventListener('keydown', flushBeforeShortcut, true)
	doc.addEventListener('pointerdown', flushReport, true)

	const resizeObserver = new ResizeObserver(() => {
		if (destroyed) return
		const nextWidth = scroller.clientWidth
		if (nextWidth !== width) {
			width = nextWidth
			const anchor = lastAnchor
			heights.reset(measureLayout(column))
			for (const slot of slots) {
				if (!slot.scene && !slot.unreadable) slot.el.style.height = `${heights.of(slot.id)}px`
			}
			if (anchor) restoreAnchor(scroller, anchor)
		}
		update()
	})
	resizeObserver.observe(scroller)

	const stopKeyboard = subscribeKeyboard(() => {
		if (!bar.hidden) showBar(true)
		const slot = caretSlot()
		if (slot?.scene && editorFocused()) revealCaret(slot.scene, false)
	})

	let lastManuscript = project.manuscript()
	const stopStore = project.subscribe(() => {
		const manuscript = project.manuscript()
		if (manuscript === lastManuscript) return
		lastManuscript = manuscript
		resync()
	})
	const stopGo = navigator.onGo((pos, opts) => {
		void pane.jumpTo(pos, opts)
	})
	const stopSync = navigator.onSync(() => {
		if (!reportTimer) return
		clearTimeout(reportTimer)
		reportTimer = null
		reportNow()
	})

	// ---------------------------------------------------------------- the pane

	const pane: EditorPane = {
		async jumpTo(pos: Position, opts: GoOptions = {}) {
			const slot = slotById.get(pos.sceneId)
			if (!slot || destroyed) return
			clearCross()
			const jump = ++jumps
			jumpTarget = slot
			try {
				if (!slot.scene && !slot.unreadable) {
					const heading = slot.el.previousElementSibling
					const top = heading?.classList.contains('folder-title')
						? (heading as HTMLElement)
						: slot.el
					scroller.scrollTop = column.offsetTop + top.offsetTop
					holdTop(slot, () => mountNow(slot))
					update()
					if (!slot.scene && !slot.unreadable) {
						await slot.loading
						if (jump !== jumps) return
						if (!slot.scene) holdTop(slot, () => mountNow(slot))
					}
				}
				const scene = slot.scene
				if (!scene || destroyed || slot.removed) return
				const view = scene.view
				const pmDoc = view.state.doc
				const head = posAtOffset(pmDoc, pos.offset)
				const select = opts.select
				const selection =
					select && select.from.sceneId === slot.id && select.to.sceneId === slot.id
						? TextSelection.between(
								pmDoc.resolve(posAtOffset(pmDoc, select.from.offset)),
								pmDoc.resolve(posAtOffset(pmDoc, select.to.offset)),
							)
						: TextSelection.near(pmDoc.resolve(head))
				caretScene = slot.id
				view.dispatch(view.state.tr.setSelection(selection))
				revealCaret(scene, true)
				update()
				if (opts.focus !== false) view.focus()
				await nextFrame()
			} finally {
				if (jumpTarget === slot) jumpTarget = null
			}
		},

		selection: () => cross ?? selectionOf(caretSlot()),

		setSelection(sel) {
			if (isCross(sel)) {
				const ends = [slotById.get(sel.anchor.sceneId), slotById.get(sel.head.sceneId)]
				if (!ends[0] || !ends[1]) return
				queue(async () => {
					await withMounted(ends as Slot[], () => setCross(sel, false))
				})
				return
			}
			clearCross()
			const slot = slotById.get(sel.head.sceneId)
			if (!slot) return
			if (slot.scene && sel.anchor.sceneId === slot.id) {
				const view = slot.scene.view
				const pmDoc = view.state.doc
				caretScene = slot.id
				view.dispatch(
					view.state.tr.setSelection(
						TextSelection.between(
							pmDoc.resolve(posAtOffset(pmDoc, sel.anchor.offset)),
							pmDoc.resolve(posAtOffset(pmDoc, sel.head.offset)),
						),
					),
				)
				return
			}
			const select = sel.anchor.sceneId === slot.id ? { from: sel.anchor, to: sel.head } : undefined
			void pane.jumpTo(sel.head, { select, focus: false })
		},

		setDecorations(source, className, ranges) {
			const before = outsideSources.get(source)
			if (ranges.size === 0) outsideSources.delete(source)
			else outsideSources.set(source, { className, ranges })
			for (const slot of mounted) {
				if (before?.ranges.has(slot.id) || ranges.has(slot.id)) slot.scene?.refreshOutside()
			}
		},

		run(command: EditorCommand) {
			if (cross) {
				// The four text styles apply to all of a selection that spans scenes; nothing else
				// does.
				const name = MARK_COMMANDS[command]
				const type = name ? profile.schema.marks[name] : undefined
				if (!type || busy) return false
				void markCross(type)
				return true
			}
			const slot = caretSlot()
			if (!slot?.scene) return false
			const cmd = commandFor(profile, command)
			if (!cmd) return false
			const view = slot.scene.view
			return cmd(view.state, view.dispatch, view)
		},

		formatState: () =>
			formatStateOf(profile, caretSlot()?.scene?.view.state ?? null, editorFocused()),

		focus() {
			const slot = caretSlot()
			if (slot?.scene) {
				slot.scene.view.focus()
				return
			}
			const first = slots[0]
			const pos = navigator.current() ?? (first ? { sceneId: first.id, offset: 0 } : null)
			if (pos) void pane.jumpTo(pos, { focus: true })
		},

		subscribe(listener) {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},

		destroy() {
			if (destroyed) return
			if (reportTimer) {
				clearTimeout(reportTimer)
				reportTimer = null
				const selection = selectionOf(caretSlot())
				if (selection) navigator.report(paneId, selection.head)
			}
			destroyed = true
			if (retryTimer !== null) clearTimeout(retryTimer)
			if (announceTimer) clearTimeout(announceTimer)
			endDrag()
			scroller.removeEventListener('pointerdown', onPointerDown, true)
			scroller.removeEventListener('mousedown', onMouseDown, true)
			live.remove()
			bar.remove()
			stopStore()
			stopGo()
			stopSync()
			stopKeyboard()
			resizeObserver.disconnect()
			win?.removeEventListener('keydown', onWindowKey)
			doc.removeEventListener('keydown', flushBeforeShortcut, true)
			doc.removeEventListener('pointerdown', flushReport, true)
			scroller.removeEventListener('focusout', flushReport)
			for (const slot of slotById.values()) {
				unmount(slot)
				slot.removed = true
			}
			mounted.clear()
			slotById.clear()
			listeners.clear()
			scroller.remove()
		},
	}

	resync()
	const start = navigator.current()
	const first = slots[0]
	const target =
		start && slotById.has(start.sceneId) ? start : first ? { sceneId: first.id, offset: 0 } : null
	if (target) {
		void pane.jumpTo(target, { focus: true }).then(() => {
			if (!destroyed) performance.mark(CARET_READY_MARK)
		})
	}

	return pane
}
