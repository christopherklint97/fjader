// The editor pane (architecture.md section 8, docs/specs/05-editor-windowing.md): the manuscript
// as one scrolling column of slots, with an editor mounted in each slot near the viewport.
import { TextSelection, type Transaction } from 'prosemirror-state'
import { t } from '../i18n'
import { SceneDocError } from '../model/convert'
import { offsetAtPos, posAtOffset } from '../model/text'
import type { GoOptions, NodeId, Position, SceneId, TextRange } from '../model/types'
import { keyboardInset, subscribeKeyboard } from '../platform/keyboard'
import { matchesShortcut } from '../platform/shortcuts'
import type { SceneDoc } from '../project/types'
import type { OutsideRanges } from './scene/decorations'
import { commandFor, formatStateOf, sameFormat } from './scene/format'
import { createSceneView, type SceneHooks, type SceneView } from './scene/scene'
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

const nextFrame = () =>
	new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

export function createEditorPane(host: HTMLElement, deps: EditorPaneDeps): EditorPane {
	const { paneId, profile, project, scenes, undo, navigator } = deps
	const doc = host.ownerDocument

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
		if (slot.id === caretScene) return true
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
		if (scene.sceneId !== caretScene) return
		if (!tr.selectionSet && !tr.docChanged) return
		if (listeners.size) {
			emit({ type: 'selection', selection: selectionOf(slotById.get(scene.sceneId) ?? null) })
			emitFormat()
		}
		scheduleReport()
		if (tr.scrolledIntoView && keyboardInset() > 0) revealCaret(scene, false)
	}

	function onKey(_scene: SceneView, event: KeyboardEvent): boolean {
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
				emit({ type: 'focus' })
			}
			if (listeners.size) emit({ type: 'selection', selection: selectionOf(slot) })
			emitFormat()
		}
	}
	const onFocusOut = (event: FocusEvent) => {
		const next = event.relatedTarget as Element | null
		if (next?.classList.contains('ProseMirror') && column.contains(next)) return
		if (focused) {
			focused = false
			emit({ type: 'blur' })
			emitFormat()
		}
	}
	scroller.addEventListener('focusin', onFocusIn)
	scroller.addEventListener('focusout', flushReport)
	scroller.addEventListener('focusout', onFocusOut)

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
	const win = doc.defaultView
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

		selection: () => selectionOf(caretSlot()),

		setSelection(sel) {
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
