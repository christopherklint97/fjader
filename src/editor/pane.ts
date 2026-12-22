// The editor pane (architecture.md section 8, docs/specs/05-editor-windowing.md): the manuscript
// as one scrolling column of slots, with an editor mounted in each slot near the viewport.
import type { MarkType, Node as PMNode, Slice } from 'prosemirror-model'
import { Selection, TextSelection, type Transaction } from 'prosemirror-state'
import { Mapping } from 'prosemirror-transform'
import type { EditorView } from 'prosemirror-view'
import { ySyncPluginKey } from 'y-prosemirror'
import { type MessageKey, t } from '../i18n'
import { type ClipboardPiece, clipboardOf, partOf, pieceOf } from '../model/clipboard'
import { docFromYdoc, SceneDocError } from '../model/convert'
import { countWords, offsetAtPos, posAtOffset } from '../model/text'
import type { GoOptions, NodeId, Position, SceneId, TextRange } from '../model/types'
import { isApple, isTouch } from '../platform/env'
import { keyboardInset, subscribeKeyboard } from '../platform/keyboard'
import { matchesShortcut } from '../platform/shortcuts'
import type { SceneDoc } from '../project/types'
import { showToast } from '../ui/toasts'
import { sliceFromClipboard } from './clipboard/content'
import { charStep, type Motion, motionOf, wordStep } from './keys/motion'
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
import {
	EditRefused,
	type Insert,
	type Part,
	replaceParts,
	toggleMarkParts,
} from './selection/edit'
import { attachMouse } from './selection/mouse'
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

/** The longest a change across scenes waits for its scenes, or a cut for the clipboard, before
 * it is given up (docs/specs/07-cross-scene-editing.md, "While a change is stored"). */
const HOLD_LIMIT_MS = 10_000
/** How often the end of a composition looks whether ProseMirror has read the composed text. */
const COMPOSE_SETTLE_MS = 30
/** How often a composition with no end yet looks whether its editor still has focus. */
const COMPOSE_WATCH_MS = 1000
/** Keys that only modify others, or that an input method sends: not replayed. */
const MODIFIER_KEYS = new Set([
	'Shift',
	'Control',
	'Alt',
	'AltGraph',
	'Meta',
	'CapsLock',
	'Fn',
	'Process',
	'Unidentified',
	'Dead',
])
/** An input method's own steps, which the editor follows. */
const COMPOSITION_INPUT = new Set([
	'insertCompositionText',
	'deleteCompositionText',
	'insertFromComposition',
	'deleteByComposition',
])

type ClipboardText = { text: string; html: string }

/** A composition (an input method, a dead key) that began over a cross-scene selection, from its
 * compositionstart until its text has replaced the selection. Compositions that begin before the
 * last one has ended join it. */
interface Composition {
	sel: ProjectSelection
	span: string
	parts: Part[]
	sceneId: SceneId
	view: EditorView
	/** The composing scene's document when the composition began, and its steps since. */
	start: PMNode
	mapping: Mapping
	/** What the compositions changed in the composing scene, in its document now; null while
	 * nothing has been. */
	range: { from: number; to: number } | null
	/** The composing scene was changed from elsewhere (another pane, a restore) meanwhile. */
	foreign: boolean
	/** Watches the selection's other scenes. */
	others: { changed(): boolean; stop(): void }
	/** Between a compositionstart and its compositionend. */
	active: boolean
	/** Set while the end is waiting for ProseMirror to read the composed text. */
	timer: ReturnType<typeof setTimeout> | undefined
	/** Ends the wait in untilSettled. */
	settled: (() => void) | null
	/** Ends the composition when its compositionend never comes. */
	watchdog: ReturnType<typeof setInterval> | undefined
}

/** A key press, as kept to be replayed. */
interface KeyLike {
	key: string
	code: string
	shiftKey: boolean
	altKey: boolean
	ctrlKey: boolean
	metaKey: boolean
}

const keyLike = (e: KeyLike): KeyLike => ({
	key: e.key,
	code: e.code,
	shiftKey: e.shiftKey,
	altKey: e.altKey,
	ctrlKey: e.ctrlKey,
	metaKey: e.metaKey,
})

const pressOf = (key: string): KeyLike => ({
	key,
	code: '',
	shiftKey: false,
	altKey: false,
	ctrlKey: false,
	metaKey: false,
})

/** True when the key types its character: one character and no command key. Alt is a command
 * key outside Apple's systems (Alt+D, Alt+F); on a Mac it types characters. */
const isCharacter = (e: KeyLike) =>
	[...e.key].length === 1 && !e.ctrlKey && !e.metaKey && !(e.altKey && !isApple())

/** True for the keys of copy, cut and paste. */
function isClipboardKey(e: KeyLike): boolean {
	const apple = isApple()
	const key = e.key.toLowerCase()
	if ((apple ? e.metaKey : e.ctrlKey) && !e.altKey && (key === 'c' || key === 'x' || key === 'v')) {
		return true
	}
	if (apple) return false
	return (e.shiftKey && (key === 'delete' || key === 'insert')) || (e.ctrlKey && key === 'insert')
}

/** A change given up after HOLD_LIMIT_MS. */
class HoldTimeout extends Error {}
/** A wait (a scene's load, a cut's clipboard write) given up after HOLD_LIMIT_MS. */
class WaitTimeout extends Error {}
/** A cut whose clipboard write failed: nothing is removed. */
class CopyFailed extends Error {}
/** A copy with nothing selected: nothing is written, and nothing is said. */
class NothingSelected extends Error {}

/** What the writer is told when a change across scenes was not made. */
function messageFor(error: unknown): MessageKey {
	if (error instanceof HoldTimeout) return 'editor.change.timeout'
	if (error instanceof WaitTimeout) return 'editor.wait.timeout'
	if (error instanceof CopyFailed) return 'editor.cut.failed'
	if (error instanceof EditRefused) {
		if (error.reason === 'load') return 'editor.change.load'
		if (error.reason === 'unreadable') return 'editor.change.unreadable'
		return 'editor.change.stale'
	}
	return 'editor.change.failed'
}

/** Waits for promise, at most HOLD_LIMIT_MS: then it throws WaitTimeout. */
function limited<T>(promise: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new WaitTimeout()), HOLD_LIMIT_MS)
	})
	return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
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
	/** While above zero, a change to a cross-scene selection is being stored. */
	let busy = 0
	/** Keyboard work runs one piece at a time, in order: movements that load scenes, changes to a
	 * cross-scene selection, and the writer's input that came while one of those ran. */
	let chain: Promise<void> = Promise.resolve()
	/** Pieces on the chain not yet done. While above zero, input waits its turn on the chain. */
	let waiting = 0
	/** While a piece of the chain runs its synchronous part (replaying input): work it starts runs
	 * at once, as part of it, and the piece waits for that work. */
	let inline: Promise<void>[] | null = null
	/** Counts changes that failed: input queued before one is dropped, since it was typed for a
	 * place the change did not make. */
	let epoch = 0
	/** A composition over a cross-scene selection whose text has not yet replaced it. */
	let composing: Composition | null = null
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
		if (composing?.sceneId === slot.id) return true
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

	/** The scenes a cross-scene selection covers, in order, as one string to compare. */
	const spanOf = (sel: ProjectSelection) =>
		partsOf(sel, sceneIds(), indexOf)
			.map((part) => part.sceneId)
			.join(' ')

	function resync() {
		// A selection whose end left the manuscript, or whose scenes in between changed (a scene
		// moved into, out of or inside it), would now cover text that was never selected.
		const span = cross ? spanOf(cross) : null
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
		if (cross && (span === '' || spanOf(cross) !== span)) clearCross()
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
		if (composing?.view === scene.view && tr.docChanged) track(composing, tr)
		if (cross && tr.docChanged && composing?.sceneId !== scene.sceneId && partFor(scene.sceneId)) {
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
		// While keyboard work runs, every key waits its turn (the browser's default is prevented).
		if (deferring()) {
			// Copy, cut and paste come as their own events, which wait their turn in onCopy and
			// onPaste.
			if (isClipboardKey(event)) return false
			if (!MODIFIER_KEYS.has(event.key)) queue(() => replayKey(keyLike(event)))
			return true
		}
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
		// The last announcement no longer holds.
		if (announceTimer) clearTimeout(announceTimer)
		announceTimer = null
		live.textContent = ''
		emit({ type: 'selection', selection: pane.selection() })
	}

	/** Sets sel again after a change to it was refused, when it still holds: its ends are in the
	 * manuscript and nothing was changed. */
	function restoreCross(sel: ProjectSelection, span: string) {
		if (cross || destroyed || spanOf(sel) !== span) return
		setCross(sel, false)
	}

	/** Mounts the slots' editors, loading their scenes if needed, keeps them mounted while fn
	 * runs, and returns what fn returns; null when a scene cannot be shown. */
	async function withMounted<T>(targets: Slot[], fn: () => T): Promise<T | null> {
		for (const slot of targets) held.set(slot.id, (held.get(slot.id) ?? 0) + 1)
		try {
			for (const slot of targets) {
				if (!slot.scene) keepAnchor(scroller, () => mountNow(slot))
				while (!slot.scene && slot.loading && !slot.removed && !destroyed) {
					await limited(slot.loading)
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
				const step = charStep(pmDoc, pos, dir)
				if (step !== null) return at(step)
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
		const x = coords.left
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

	/** True when input must wait its turn on the chain: work is on it, and this is not that work
	 * replaying input. */
	const deferring = () => waiting > 0 && inline === null

	/** Runs keyboard work on the chain, after the work before it: a press waits for the scene the
	 * one before loads, and for a change before it to be stored. Called while a piece of the chain
	 * replays input, it runs at once, as part of that piece. Work queued before a change that then
	 * fails is dropped. */
	function queue(work: () => Promise<void>) {
		if (inline) {
			inline.push(work().catch(pieceFailed))
			return
		}
		const at = epoch
		waiting++
		chain = chain
			.then(async () => {
				if (at !== epoch || destroyed) return
				const started: Promise<void>[] = []
				inline = started
				let first: Promise<void>
				try {
					first = work()
				} finally {
					inline = null
				}
				await first
				for (const more of started) await more
			})
			.catch(pieceFailed)
			.finally(() => {
				waiting--
			})
	}

	/** A piece of the chain failed. When it waited too long for a scene, the input that waited for
	 * it is dropped, since it was typed for a place the caret did not reach, and the writer is told. */
	function pieceFailed(error: unknown) {
		if (!(error instanceof WaitTimeout)) {
			console.error(error)
			return
		}
		epoch++
		showToast(t('editor.wait.timeout'))
	}

	/** Handles a key press that waited its turn as it would have been handled then, in the scene
	 * that has the caret now. */
	async function replayKey(key: KeyLike) {
		const view = caretSlot()?.scene?.view
		if (!view) return
		const event = new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true })
		if (!view.someProp('handleKeyDown', (f) => f(view, event))) await defaultKey(view, key)
		// An undo or redo it asked for is done before the next key.
		await limited(historyChain)
	}

	/** What the browser does with a key that no handler takes, for a replayed key: it moves the
	 * caret, deletes a character, or types one. Other keys are dropped. */
	async function defaultKey(view: EditorView, key: KeyLike) {
		const motion = motionOf(key, isApple())
		if (motion) {
			const sel = selectionOf(caretSlot())
			if (sel) await move(sel.anchor, sel.head, motion)
			return
		}
		if (key.ctrlKey || key.metaKey) return
		const { state } = view
		if (key.key === 'Backspace' || key.key === 'Delete') {
			if (!state.selection.empty) {
				view.dispatch(state.tr.deleteSelection().scrollIntoView())
				return
			}
			const head = state.selection.head
			const to = charStep(state.doc, head, key.key === 'Delete' ? 1 : -1)
			if (to !== null) {
				view.dispatch(state.tr.delete(Math.min(head, to), Math.max(head, to)).scrollIntoView())
			}
			return
		}
		if (isCharacter(key)) view.dispatch(state.tr.insertText(key.key).scrollIntoView())
	}

	/** Moves the head from head by motion, across scenes; with extend the anchor stays. */
	async function move(anchor: Position, head: Position, motion: Motion) {
		const next = await moved(head, motion)
		if (!next) return
		if (!motion.extend) return placeCaret(next)
		const ends = [slotById.get(anchor.sceneId), slotById.get(next.sceneId)]
		if (ends[0] && ends[1]) {
			await withMounted(ends as Slot[], () => setCross({ anchor, head: next }, true))
		}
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
		queue(() => move(anchor, head, motion))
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
			// Shift+Delete is Cut on Windows and Linux: the browser's cut event goes to onCopy.
			if (key === 'Delete' && event.shiftKey && !isApple()) return false
			if (key === 'Backspace' || key === 'Delete') {
				editCross(null)
				return true
			}
			if (key === 'Enter' && !command) {
				editCross({ split: true })
				return true
			}
			if (isCharacter(event)) {
				editCross({ text: key })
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

	/** Selects the whole manuscript. Its two end scenes are not mounted for it (that would cost
	 * more than the rest); the last is read to find where it ends. */
	async function selectManuscript() {
		const first = slots[0]
		const last = slots[slots.length - 1]
		if (!first || !last) return
		if (first === last) {
			await withMounted([first], () => selectSceneOf(viewOf(first)))
			return
		}
		let lastDoc = docNow(last.id)
		if (!lastDoc) {
			const acquiring = scenes.acquire(last.id)
			const scene = await limited(acquiring).catch((error: unknown) => {
				// Released once it loads after all.
				acquiring.then(
					() => scenes.release(last.id),
					() => {},
				)
				throw error
			})
			try {
				lastDoc = docFromYdoc(scene.ydoc, profile)
			} finally {
				scenes.release(last.id)
			}
		}
		if (destroyed || slots[0] !== first || slots[slots.length - 1] !== last) return
		setCross(
			{
				anchor: { sceneId: first.id, offset: 0 },
				head: { sceneId: last.id, offset: offsetAtPos(lastDoc, edgeOf(lastDoc, 1)) },
			},
			false,
		)
	}

	/** Runs work, which stores a change, on the chain: the writer's input waits until it is done and
	 * is then applied in order. Work calls begin() just before it changes anything; when that has
	 * not happened within HOLD_LIMIT_MS, the change is given up (begin() returns false from then
	 * on, so nothing is changed later). When work fails or is given up, the input that waited for
	 * it is dropped, fail is called (changed: begin() had been called) and the writer is told why. */
	function hold(work: Work, fail: (error: unknown, changed: boolean) => void) {
		queue(() => holdNow(work, fail))
	}

	type Work = (begin: () => boolean) => Promise<void>

	/** hold's work, run now by a piece of the chain. With keepInput, the input that waited is
	 * applied also when work fails, and the writer is told `message`. */
	async function holdNow(
		work: Work,
		fail: (error: unknown, changed: boolean) => void,
		options: { keepInput?: boolean; message?: MessageKey } = {},
	) {
		busy++
		scroller.classList.add('fj-editor--busy')
		let state = 'waiting' as 'waiting' | 'changing' | 'given up'
		const begin = () => {
			if (state === 'given up') return false
			state = 'changing'
			return true
		}
		let timer: ReturnType<typeof setTimeout> | undefined
		const limit = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				if (state !== 'waiting') return
				state = 'given up'
				reject(new HoldTimeout())
			}, HOLD_LIMIT_MS)
		})
		const running = work(begin)
		// Given up, its own refusal later is not reported again.
		running.catch(() => {})
		try {
			await Promise.race([running, limit])
		} catch (error) {
			if (!options.keepInput) epoch++
			fail(error, state === 'changing')
			// After the change was made, `message` (what was not done) does not hold.
			const own = state === 'changing' ? undefined : options.message
			showToast(t(own ?? messageFor(error)))
			if (
				!(
					error instanceof EditRefused ||
					error instanceof HoldTimeout ||
					error instanceof WaitTimeout ||
					error instanceof CopyFailed
				)
			) {
				console.error(error)
			}
		} finally {
			clearTimeout(timer)
			busy--
			if (!busy) scroller.classList.remove('fj-editor--busy')
		}
	}

	/** Watches scenes for changes (a composition, another pane, a restore): text that a change
	 * waiting for its turn would remove or move without knowing it. */
	function watchScenes(ids: Iterable<SceneId>) {
		const watched = new Set(ids)
		let changed = false
		const stop = scenes.onChange((sceneId) => {
			if (watched.has(sceneId)) changed = true
		})
		return { changed: () => changed, stop }
	}

	const idsOf = (parts: readonly Part[]) => parts.map((part) => part.sceneId)

	/** Replaces the cross-scene selection sel (typing, deleting, cutting, pasting), after `before`
	 * (a cut's clipboard write) has succeeded. Nothing is changed when `before` fails, a scene
	 * cannot be loaded or read, or the selection stops holding before the change is made (a scene
	 * moved, a scene in it changed); the selection then stays, where it still holds. */
	function editCross(insert: Insert, before?: Promise<unknown>, sel = cross) {
		if (!sel) return
		const parts = partsOf(sel, sceneIds(), indexOf)
		const span = spanOf(sel)
		const watch = watchScenes(idsOf(parts))
		clearCross()
		hold(
			async (begin) => {
				let caret: Position | null
				try {
					if (before) {
						await before.catch((error: unknown) => {
							throw new CopyFailed(String(error))
						})
					}
					caret = await replaceParts(editDeps, parts, insert, {
						valid: () => !watch.changed() && spanOf(sel) === span && begin(),
					})
				} finally {
					watch.stop()
				}
				if (caret) await placeCaret(caret)
			},
			(error, changed) => {
				watch.stop()
				if (changed || (error instanceof EditRefused && error.reason === 'stale')) return
				restoreCross(sel, span)
			},
		)
	}

	/** Toggles a mark on the cross-scene selection, which stays. */
	function markCross(type: MarkType) {
		const sel = cross
		if (!sel) return
		const parts = partsOf(sel, sceneIds(), indexOf)
		const span = spanOf(sel)
		const watch = watchScenes(idsOf(parts))
		hold(
			async (begin) => {
				try {
					await toggleMarkParts(editDeps, parts, type, {
						valid: () => {
							const ok = !watch.changed() && spanOf(sel) === span && begin()
							// Only marks change: the offsets hold, and the selection stays.
							keepCross = ok
							return ok
						},
					})
				} finally {
					keepCross = false
					watch.stop()
				}
			},
			() => watch.stop(),
		)
	}

	/** The clipboard content of parts: built here at once when every scene is in memory, else
	 * with the others read from storage. */
	function clipboardFor(parts: readonly Part[]): {
		now: ClipboardText | null
		later: Promise<ClipboardText>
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
	function writeLater(content: Promise<ClipboardText>): Promise<void> {
		const clipboard = win?.navigator.clipboard
		if (!clipboard) return Promise.reject(new Error('No clipboard'))
		const Item = win && 'ClipboardItem' in win ? win.ClipboardItem : undefined
		const blob = (type: 'text/plain' | 'text/html') =>
			content.then((c) => new Blob([type === 'text/plain' ? c.text : c.html], { type }))
		const written = Item
			? clipboard.write([
					new Item({ 'text/plain': blob('text/plain'), 'text/html': blob('text/html') }),
				])
			: content.then((c) => clipboard.writeText(c.text))
		// Reported by the caller.
		written.catch(() => {})
		return written
	}

	/** Tells the writer a copy failed; the selection stays. */
	const copyFailed = (error: unknown) => {
		if (error instanceof NothingSelected) return
		console.error(error)
		showToast(t('editor.copy.failed'))
	}

	/** A copy or cut that came while keyboard work ran: the clipboard is written (the request made
	 * now, while the browser allows it) with what is selected once that work is done. */
	function copyLater(cut: boolean) {
		let fill: (content: Promise<ClipboardText>) => void = () => {}
		const written = writeLater(
			new Promise<ClipboardText>((resolve) => {
				fill = resolve
			}),
		)
		queue(async () => {
			const sel = cross
			if (sel) {
				fill(clipboardFor(partsOf(sel, sceneIds(), indexOf)).later)
				if (cut) editCross(null, written)
				else written.catch(copyFailed)
				return
			}
			const view = caretSlot()?.scene?.view
			if (!view || view.state.selection.empty) {
				fill(Promise.reject(new NothingSelected()))
				return
			}
			const { from, to } = view.state.selection
			const copied = view.state.doc
			fill(Promise.resolve(clipboardOf([pieceOf(view.state.selection.content().content)])))
			// A copy changes nothing, so what comes after it need not wait for the clipboard.
			if (!cut) {
				written.catch(copyFailed)
				return
			}
			try {
				await limited(written)
			} catch (error) {
				if (error instanceof NothingSelected) return
				if (!(error instanceof WaitTimeout)) console.error(error)
				epoch++
				showToast(t('editor.cut.failed'))
				return
			}
			// Only what was copied is removed: not when the scene or the selection changed meanwhile.
			const now = view.state.selection
			if (view.isDestroyed || view.state.doc !== copied || now.from !== from || now.to !== to) {
				showToast(t('editor.cut.changed'))
				return
			}
			view.dispatch(view.state.tr.deleteSelection().scrollIntoView())
		})
	}

	/** Input that came without a key press (a phone's keyboard, dictation) as the pane applies it:
	 * over a cross-scene selection, or, when it waited its turn, where the caret is now. */
	async function inputNow(type: string, data: string | null) {
		if (type.startsWith('delete')) {
			if (cross) return editCross(null)
			return replayKey(pressOf(type.includes('Forward') ? 'Delete' : 'Backspace'))
		}
		if (type === 'insertParagraph' || type === 'insertLineBreak') {
			if (cross) return editCross({ split: true })
			return replayKey(pressOf('Enter'))
		}
		if (!data || !type.startsWith('insert')) return
		if (cross) return editCross({ text: data })
		// A replacement (autocorrect) does not wait (onBeforeInput); other text is typed at the caret.
		const view = caretSlot()?.scene?.view
		view?.dispatch(view.state.tr.insertText(data).scrollIntoView())
	}

	/** A paste as the pane applies it: over a cross-scene selection, or, when it waited its turn,
	 * over the selection now. */
	function pasteNow(slice: Slice) {
		if (cross) return editCross({ slice })
		const view = caretSlot()?.scene?.view
		view?.dispatch(
			view.state.tr.replaceSelection(slice).scrollIntoView().setMeta('uiEvent', 'paste'),
		)
	}

	/** Begins a composition over the cross-scene selection in the slot's scene. What it puts in
	 * the scene stays there until it has ended; then its text replaces the selection, as one undo
	 * step with it. Until then the writer's other input waits on the chain, and the selection's
	 * scenes are loaded meanwhile. */
	function composeOver(sel: ProjectSelection, slot: Slot, view: EditorView) {
		const parts = partsOf(sel, sceneIds(), indexOf)
		if (!parts.some((part) => part.sceneId === slot.id)) return
		const ids = idsOf(parts)
		const c: Composition = {
			sel,
			span: spanOf(sel),
			parts,
			sceneId: slot.id,
			view,
			start: view.state.doc,
			mapping: new Mapping(),
			range: null,
			foreign: false,
			others: watchScenes(ids.filter((id) => id !== slot.id)),
			active: true,
			timer: undefined,
			settled: null,
			watchdog: undefined,
		}
		composing = c
		let quiet = 0
		c.watchdog = setInterval(() => {
			// No compositionend came, but the scene's editor lost focus, so the composition cannot
			// go on. (Not ProseMirror's own composing flag: on Android it turns off after a pause
			// while the input method still composes.)
			if (!c.active || (!view.isDestroyed && view.hasFocus())) {
				quiet = 0
				return
			}
			if (++quiet < 2) return
			c.active = false
			settleSoon(c)
		}, COMPOSE_WATCH_MS)
		scenes.prefetch(ids)
		const loads = ids.map((id) => scenes.acquire(id))
		let close = () => {}
		// One undo step: what is composed, and the replacement.
		void undo.group(
			() =>
				new Promise<void>((resolve) => {
					close = resolve
				}),
		)
		queue(async () => {
			try {
				await replaceComposed(c, Promise.allSettled(loads))
			} finally {
				if (composing === c) composing = null
				clearTimeout(c.timer)
				clearInterval(c.watchdog)
				c.others.stop()
				close()
				for (const [i, load] of loads.entries()) {
					load.then(
						() => scenes.release(ids[i] as SceneId),
						() => {},
					)
				}
			}
		})
	}

	/** A step in the composing scene: mapped, and what it changed added to the composed range. */
	function track(c: Composition, tr: Transaction) {
		if (tr.getMeta(ySyncPluginKey)?.isChangeOrigin === true) c.foreign = true
		c.mapping.appendMapping(tr.mapping)
		let range = c.range && {
			from: tr.mapping.map(c.range.from, -1),
			to: tr.mapping.map(c.range.to, 1),
		}
		for (const [i, map] of tr.mapping.maps.entries()) {
			const rest = tr.mapping.slice(i + 1)
			map.forEach((_from, _to, start, end) => {
				const from = rest.map(start, -1)
				const to = rest.map(end, 1)
				range = range
					? { from: Math.min(range.from, from), to: Math.max(range.to, to) }
					: { from, to }
			})
		}
		c.range = range
	}

	/** Looks, a moment after a composition ends, whether the editor has read its text. */
	function settleSoon(c: Composition) {
		clearTimeout(c.timer)
		c.timer = setTimeout(() => {
			c.timer = undefined
			if (c.active) return
			if (!c.view.isDestroyed && c.view.composing) {
				settleSoon(c)
				return
			}
			const settled = c.settled
			c.settled = null
			settled?.()
		}, COMPOSE_SETTLE_MS)
	}

	/** Resolves once the composition has ended and its text is read, at once if it has. */
	const untilSettled = (c: Composition) =>
		c.active || c.timer !== undefined
			? new Promise<void>((resolve) => {
					c.settled = resolve
				})
			: Promise.resolve()

	/** The end of a composition over a cross-scene selection: the composed text replaces the
	 * selection. When the selection no longer holds (a scene in it, or the composing scene, was
	 * changed from elsewhere; the selection was changed; the composition went outside the
	 * selection), nothing more is changed: the composed text stays where it was typed, and the
	 * writer is told. */
	async function replaceComposed(c: Composition, loads: Promise<unknown>) {
		await untilSettled(c)
		const kept = () => {
			if (cross === c.sel) clearCross()
			showToast(t('editor.compose.kept'))
		}
		try {
			await limited(loads)
		} catch {
			kept()
			return
		}
		// A composition that began while the scenes loaded joined this one.
		await untilSettled(c)
		composing = null
		const { view } = c
		if (destroyed) return
		const range = c.range
		const now = view.state.doc
		// Nothing was composed (it was cancelled): the selection stays.
		if (!range || now.eq(c.start)) return
		const own = c.parts.find((part) => part.sceneId === c.sceneId)?.part
		const from = own?.from == null ? 0 : c.mapping.map(posAtOffset(c.start, own.from), -1)
		const to = own?.to == null ? now.content.size : c.mapping.map(posAtOffset(c.start, own.to), 1)
		if (
			!own ||
			view.isDestroyed ||
			c.foreign ||
			c.others.changed() ||
			cross !== c.sel ||
			spanOf(c.sel) !== c.span ||
			range.from < from ||
			range.to > to ||
			!now.resolve(range.from).sameParent(now.resolve(range.to))
		) {
			kept()
			return
		}
		const text = now.textBetween(range.from, range.to)
		const parts = c.parts.map((part) =>
			part.sceneId === c.sceneId
				? {
						sceneId: part.sceneId,
						part: {
							from: own.from === null ? null : offsetAtPos(now, from),
							to: own.to === null ? null : offsetAtPos(now, to),
						},
					}
				: part,
		)
		const watch = watchScenes([c.sceneId])
		clearCross()
		await holdNow(
			async (begin) => {
				let caret: Position | null
				try {
					caret = await replaceParts(editDeps, parts, text ? { text } : null, {
						valid: () =>
							!watch.changed() && !c.others.changed() && spanOf(c.sel) === c.span && begin(),
					})
				} finally {
					watch.stop()
				}
				if (caret) await placeCaret(caret)
			},
			() => watch.stop(),
			{ keepInput: true, message: 'editor.compose.kept' },
		)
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
		const cut = event.type === 'cut'
		if (deferring()) {
			stop()
			copyLater(cut)
			return
		}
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
		let written: Promise<void> | undefined
		if (now && event.clipboardData) {
			event.clipboardData.setData('text/plain', now.text)
			event.clipboardData.setData('text/html', now.html)
		} else {
			written = writeLater(later)
			if (!cut) written.catch(copyFailed)
		}
		if (cut) editCross(null, written)
	}
	const onPaste = (event: ClipboardEvent) => {
		const wait = deferring()
		if (!wait && (!cross || !event.clipboardData)) return
		event.preventDefault()
		event.stopPropagation()
		if (!event.clipboardData) return
		// Read now: the clipboard's data is gone after the event.
		const slice = sliceFromClipboard(event.clipboardData, profile.schema, doc)
		// A clipboard with nothing the editor can hold (an image, nothing) changes nothing.
		if (!slice) return
		if (wait) queue(async () => pasteNow(slice))
		else pasteNow(slice)
	}
	// Input that comes without a key press (a phone's keyboard, dictation), and drops.
	const onBeforeInput = (event: InputEvent) => {
		const type = event.inputType
		// An input method's own steps go to the editor (they cannot be prevented); undo and redo
		// to the scene's handler.
		if (type === 'historyUndo' || type === 'historyRedo' || COMPOSITION_INPUT.has(type)) return
		const wait = deferring()
		if (!wait && !cross) return
		// A replacement (autocorrect, a spelling suggestion) names a range of the page as it is
		// now: it is applied there at once. A change waiting for its turn over that scene is then
		// refused (watchScenes), so the text is not lost.
		if (wait && type === 'insertReplacementText') return
		event.preventDefault()
		event.stopPropagation()
		const data = event.data
		if (wait) queue(() => inputNow(type, data))
		else void inputNow(type, data)
	}
	// A composition over a cross-scene selection (composeOver). One that begins while other
	// keyboard work waits goes to the page: a change waiting over its scene is then refused.
	const onCompositionStart = (event: CompositionEvent) => {
		const c = composing
		if (c) {
			// Before the last one's text replaced the selection: it joins.
			c.active = true
			clearTimeout(c.timer)
			c.timer = undefined
			return
		}
		if (!cross || deferring()) return
		const slot = slotAt(event.target as Element) ?? caretSlot()
		const view = slot?.scene?.view
		if (slot && view) composeOver(cross, slot, view)
	}
	const onCompositionEnd = () => {
		const c = composing
		if (!c?.active) return
		c.active = false
		settleSoon(c)
	}
	const onDrop = (event: DragEvent) => {
		if (!deferring()) return
		event.preventDefault()
		event.stopPropagation()
	}
	scroller.addEventListener('copy', onCopy, true)
	scroller.addEventListener('cut', onCopy, true)
	scroller.addEventListener('paste', onPaste, true)
	scroller.addEventListener('beforeinput', onBeforeInput, true)
	scroller.addEventListener('compositionstart', onCompositionStart, true)
	scroller.addEventListener('compositionend', onCompositionEnd, true)
	scroller.addEventListener('drop', onDrop, true)

	const sceneOfSlot = (slot: Slot | undefined) =>
		slot && { id: slot.id, index: slot.index, view: slot.scene?.view ?? null }
	const detachMouse = attachMouse({
		scroller,
		column,
		sceneAt: (el) => sceneOfSlot(slotAt(el)),
		sceneById: (id) => sceneOfSlot(slotById.get(id)),
		cross: () => cross,
		anchorIn: (sceneId) =>
			selectionOf(sceneId ? (slotById.get(sceneId) ?? null) : caretSlot())?.anchor ?? null,
		setCross,
		clearCross,
		scrolled: update,
	})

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

	// An end scene of the selection changed elsewhere (a snapshot restored, a find and replace)
	// while it is not mounted: the selection's offsets no longer hold. A mounted one is seen by
	// onTransaction.
	const stopChanges = scenes.onChange((sceneId) => {
		if (!cross || keepCross || composing || slotById.get(sceneId)?.scene) return
		if (sceneId === cross.anchor.sceneId || sceneId === cross.head.sceneId) clearCross()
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
			if (deferring()) {
				// After the keyboard work before it, like a key.
				queue(async () => {
					pane.run(command)
				})
				return true
			}
			if (cross) {
				// The four text styles apply to all of a selection that spans scenes; nothing else
				// does.
				const name = MARK_COMMANDS[command]
				const type = name ? profile.schema.marks[name] : undefined
				if (!type) return false
				markCross(type)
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
			detachMouse()
			live.remove()
			bar.remove()
			stopStore()
			stopChanges()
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
