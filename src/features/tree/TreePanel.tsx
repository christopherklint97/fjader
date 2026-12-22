// The project tree, in the sidebar (a bottom sheet when narrow): docs/specs/06-tree-structure.md.
// It follows the WAI-ARIA tree pattern with a keyboard equivalent for every drag.
import {
	type CSSProperties,
	type KeyboardEvent,
	type MouseEvent,
	memo,
	type RefObject,
	useCallback,
	useDeferredValue,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import { t } from '../../i18n'
import type { NodeId, NodeRow } from '../../model/types'
import { isNarrow } from '../../platform/env'
import { useProject } from '../../project'
import { MenuItem } from '../../ui/Menu'
import {
	createNode,
	mergeWithPrevious,
	reportError,
	splitAtCaret,
	TREE_GOTO_MARK,
	trashNode,
} from './actions'
import { loadCollapsed, saveCollapsed } from './collapsed'
import { Details } from './Details'
import { attachDrag, type DropTarget } from './drag'
import {
	ancestorsOf,
	collapsedByDefault,
	type FlatRow,
	flatten,
	isNoop,
	type KeyMove,
	nextByLetter,
	type Placement,
	placementFor,
	planKeyMove,
	positionOf,
	scenesUnder,
	wordCounts,
	zoneAt,
} from './plan'
import { setSheetOpen } from './sidebar'
import { TrashDialog, trashRoots } from './TrashDialog'
import './tree.css'
import { OVERSCAN, slices, VIRTUAL_FROM } from './window'

const numbers = new Intl.NumberFormat()

function wordsText(words: number): string {
	return words === 1 ? t('tree.word') : t('tree.words', { count: numbers.format(words) })
}

function titleOf(node: NodeRow): string {
	return node.title || t(node.kind === 'folder' ? 'tree.untitledFolder' : 'tree.untitledScene')
}

const KEY_MOVES: Record<string, KeyMove> = {
	ArrowUp: 'up',
	ArrowDown: 'down',
	ArrowRight: 'in',
	ArrowLeft: 'out',
}

/** What the rows ask of the panel. A ref, so that rows stay memoised. */
interface Api {
	click(id: NodeId, event: MouseEvent): void
	rename(id: NodeId): void
	toggle(id: NodeId): void
	focused(id: NodeId): void
	menu(id: NodeId, button: HTMLElement): void
	commit(id: NodeId, title: string): void
	cancel(id: NodeId): void
}

const COUNT_THROTTLE_MS = 150

// The moves of Alt+arrows as menu items: a touch screen reader cannot drag or press Alt.
const MOVE_ITEMS: {
	move: KeyMove
	label: 'tree.moveUp' | 'tree.moveDown' | 'tree.moveIn' | 'tree.moveOut'
}[] = [
	{ move: 'up', label: 'tree.moveUp' },
	{ move: 'down', label: 'tree.moveDown' },
	{ move: 'in', label: 'tree.moveIn' },
	{ move: 'out', label: 'tree.moveOut' },
]

export function TreePanel() {
	const project = useProject()
	const { store, navigator } = project
	const projectId = store.meta().projectId

	// A change to the tree shows at once; word counts that arrive in bursts (a scene's text loaded
	// by an export, say) are folded into one update.
	const subscribe = useCallback(
		(notify: () => void) => {
			let root = store.children(null)
			let timer: ReturnType<typeof setTimeout> | undefined
			const off = store.subscribe(() => {
				const next = store.children(null)
				if (next !== root) {
					root = next
					clearTimeout(timer)
					timer = undefined
					notify()
				} else if (timer === undefined) {
					timer = setTimeout(() => {
						timer = undefined
						notify()
					}, COUNT_THROTTLE_MS)
				}
			})
			return () => {
				off()
				clearTimeout(timer)
			}
		},
		[store],
	)
	const version = useSyncExternalStore(subscribe, store.version, store.version)
	const readCurrent = () => navigator.current()?.sceneId ?? null
	const current = useSyncExternalStore(navigator.subscribe, readCurrent, readCurrent)

	const [collapsed, setCollapsedState] = useState<Set<NodeId>>(
		() => loadCollapsed(projectId) ?? collapsedByDefault(store, current),
	)
	const collapsedRef = useRef(collapsed)
	const [selection, setSelection] = useState<{ id: NodeId; scene: NodeId | null } | null>(null)
	const [focusId, setFocusId] = useState<NodeId | null>(null)
	const [editing, setEditing] = useState<{ id: NodeId; isNew: boolean } | null>(null)
	const [dragId, setDragId] = useState<NodeId | null>(null)
	const [drop, setDrop] = useState<DropTarget | null>(null)
	const [menu, setMenu] = useState<{ id: NodeId; rect: DOMRect } | null>(null)
	const [details, setDetails] = useState<NodeId | null>(null)
	const [trashOpen, setTrashOpen] = useState(false)
	const [announcement, setAnnouncement] = useState('')

	const listRef = useRef<HTMLDivElement>(null)
	// The first and last row in view of a long tree; null until the list has been measured.
	const [range, setRange] = useState<readonly [number, number] | null>(null)
	const menuRef = useRef<HTMLDivElement>(null)
	const pendingFocus = useRef<NodeId | null>(null)
	const scrollTarget = useRef<NodeId | null>(current)
	const typed = useRef<{ text: string; at: number }>({ text: '', at: 0 })

	// biome-ignore lint/correctness/useExhaustiveDependencies: version stands for the tree.
	const rows = useMemo(() => flatten(store, collapsed), [store, collapsed, version])
	// Counts change with every scene a load or an export touches: they are drawn at a lower
	// priority, in slices, so that they never hold up the page.
	const countsVersion = useDeferredValue(version)
	// biome-ignore lint/correctness/useExhaustiveDependencies: countsVersion stands for the stats.
	const counts = useMemo(
		() => wordCounts(store, (id) => store.stats(id).words),
		[store, countsVersion],
	)

	// Only a selection made while the caret was in the scene it names counts: it ends when the
	// caret moves elsewhere.
	const selectedId = selection && selection.scene === current ? selection.id : null

	const setCollapsed = (next: Set<NodeId>) => {
		collapsedRef.current = next
		setCollapsedState(next)
		saveCollapsed(projectId, next)
	}
	const expand = (id: NodeId) => {
		if (!collapsedRef.current.has(id)) return
		const next = new Set(collapsedRef.current)
		next.delete(id)
		setCollapsed(next)
	}
	const collapse = (id: NodeId) => {
		if (collapsedRef.current.has(id)) return
		setCollapsed(new Set(collapsedRef.current).add(id))
	}

	const announce = (text: string) =>
		setAnnouncement((previous) => (previous === text ? `${text}\u200b` : text))

	// The row of the scene that holds the caret is shown: its folders open and the list scrolls.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the caret's scene changes.
	useEffect(() => {
		if (!current) return
		scrollTarget.current = current
		const closed = ancestorsOf(store, current).filter((id) => collapsedRef.current.has(id))
		if (closed.length > 0) {
			const next = new Set(collapsedRef.current)
			for (const id of closed) next.delete(id)
			setCollapsed(next)
		}
		const el = rowElement(current)
		if (el) {
			scrollTarget.current = null
			ensureVisible(el)
		}
	}, [current])

	const ensureVisible = (el: HTMLElement) => {
		const list = listRef.current
		if (!list) return
		const a = el.getBoundingClientRect()
		const b = list.getBoundingClientRect()
		if (a.top < b.top) list.scrollTop -= b.top - a.top
		else if (a.bottom > b.bottom) list.scrollTop += a.bottom - b.bottom
	}
	const rowElement = (id: NodeId) =>
		listRef.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`) ?? null

	const measure = () => {
		const list = listRef.current
		const height = list?.querySelector<HTMLElement>('[role="treeitem"]')?.offsetHeight
		if (rows.length <= VIRTUAL_FROM || !list || !height || !list.clientHeight) return
		const first = Math.floor(list.scrollTop / height) - OVERSCAN
		const last = Math.ceil((list.scrollTop + list.clientHeight) / height) + OVERSCAN
		setRange((old) => (old && old[0] === first && old[1] === last ? old : [first, last]))
	}

	useLayoutEffect(() => {
		measure()
		if (pendingFocus.current) {
			const el = rowElement(pendingFocus.current)
			if (el) {
				pendingFocus.current = null
				el.focus({ preventScroll: true })
				ensureVisible(el)
			}
		}
		if (scrollTarget.current) {
			const el = rowElement(scrollTarget.current)
			if (el) {
				scrollTarget.current = null
				ensureVisible(el)
			}
		}
	})

	// ------------------------------------------------------------------ commands

	const goToScene = (sceneId: NodeId, closeSheet = true) => {
		performance.mark(TREE_GOTO_MARK)
		if (isNarrow()) {
			// On a phone the sheet closes and the caret waits for a tap: no keyboard pops up.
			navigator.goTo({ sceneId, offset: 0 }, { focus: false })
			if (closeSheet) setSheetOpen(false)
		} else navigator.goTo({ sceneId, offset: 0 })
	}

	const move = async (id: NodeId, to: Placement | null) => {
		const node = store.node(id)
		if (!node) return
		if (!to) {
			announce(t('tree.cannotMove', { title: titleOf(node) }))
			return
		}
		pendingFocus.current = id
		if (isNoop(store, id, to)) return
		if (to.parentId) expand(to.parentId)
		try {
			await store.move(id, to.parentId, to.after)
		} catch (error) {
			reportError(error)
			return
		}
		const place = positionOf(store, id)
		if (!place) return
		announce(
			place.parent
				? t('tree.moved', { parent: titleOf(place.parent), position: place.position })
				: t('tree.movedTop', { position: place.position }),
		)
	}

	const create = async (kind: NodeRow['kind'], anchor: NodeId | null) => {
		try {
			const node = await createNode(project, kind, anchor)
			if (node.parentId) expand(node.parentId)
			if (kind === 'scene') {
				setSelection({ id: node.id, scene: node.id })
				navigator.goTo({ sceneId: node.id, offset: 0 }, { focus: false })
			} else setSelection({ id: node.id, scene: navigator.current()?.sceneId ?? null })
			scrollTarget.current = node.id
			setEditing({ id: node.id, isNew: true })
		} catch (error) {
			reportError(error)
		}
	}

	const trash = (id: NodeId) => {
		const index = rows.findIndex((r) => r.node.id === id)
		pendingFocus.current = (rows[index + 1] ?? rows[index - 1])?.node.id ?? null
		const title = titleOf(store.node(id) as NodeRow)
		trashNode(project, id).then((done) => {
			if (done) announce(t('tree.trashed', { title }))
		})
	}

	const openMenu = (id: NodeId, anchor: HTMLElement) => {
		setMenu({ id, rect: anchor.getBoundingClientRect() })
	}

	const api = useRef<Api>(null as unknown as Api)
	api.current = {
		click(id, event) {
			if ((event.target as Element).closest('input, button')) return
			setFocusId(id)
			const node = store.node(id)
			if (!node) return
			if (node.kind === 'scene') {
				setSelection({ id, scene: id })
				goToScene(id)
			} else {
				expand(id)
				const first = scenesUnder(store, id)[0]
				setSelection({ id, scene: first ?? current })
				if (first) goToScene(first, false)
			}
		},
		rename: (id) => setEditing({ id, isNew: false }),
		toggle(id) {
			if (collapsedRef.current.has(id)) expand(id)
			else collapse(id)
		},
		focused(id) {
			setFocusId(id)
			setSelection({ id, scene: current })
		},
		menu: openMenu,
		commit(id, title) {
			const wasNew = editing?.isNew === true && store.node(id)?.kind === 'scene'
			setEditing(null)
			// A new scene takes the caret; any other row gets the focus back.
			if (!wasNew || isNarrow()) pendingFocus.current = id
			const node = store.node(id)
			const next = title.trim()
			if (node && next !== node.title) store.update(id, { title: next }).catch(reportError)
			if (wasNew) {
				if (isNarrow()) setSheetOpen(false)
				else navigator.goTo({ sceneId: id, offset: 0 })
			}
		},
		cancel(id) {
			const wasNew = editing?.isNew === true && store.node(id)?.kind === 'scene'
			setEditing(null)
			if (!wasNew || isNarrow()) pendingFocus.current = id
			if (wasNew) {
				if (isNarrow()) setSheetOpen(false)
				else navigator.goTo({ sceneId: id, offset: 0 })
			}
		},
	}

	// ------------------------------------------------------------------ keyboard

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const el = event.target as HTMLElement
		if (el.getAttribute('role') !== 'treeitem' || !el.dataset.nodeId) return
		const id = el.dataset.nodeId
		const index = rows.findIndex((r) => r.node.id === id)
		const row = rows[index]
		if (!row) return
		const focusAt = (i: number) => {
			const target = rows[Math.max(0, Math.min(rows.length - 1, i))]
			if (target) {
				pendingFocus.current = target.node.id
				setFocusId(target.node.id)
				const dom = rowElement(target.node.id)
				dom?.focus({ preventScroll: true })
				if (dom) ensureVisible(dom)
			}
		}
		const handled = () => event.preventDefault()

		if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
			const direction = KEY_MOVES[event.key]
			if (direction) {
				handled()
				void move(id, planKeyMove(store, id, direction))
			}
			return
		}
		if (event.ctrlKey || event.metaKey) return

		switch (event.key) {
			case 'ArrowDown':
				handled()
				focusAt(index + 1)
				return
			case 'ArrowUp':
				handled()
				focusAt(index - 1)
				return
			case 'Home':
				handled()
				focusAt(0)
				return
			case 'End':
				handled()
				focusAt(rows.length - 1)
				return
			case 'ArrowRight':
				handled()
				if (row.node.kind === 'folder') {
					if (!row.expanded) expand(id)
					else if (row.hasChildren) focusAt(index + 1)
				}
				return
			case 'ArrowLeft': {
				handled()
				if (row.node.kind === 'folder' && row.expanded) collapse(id)
				else if (row.node.parentId) {
					const parent = rows.findIndex((r) => r.node.id === row.node.parentId)
					if (parent >= 0) focusAt(parent)
				}
				return
			}
			case 'Enter':
			case ' ':
				handled()
				api.current.click(id, { target: el } as unknown as MouseEvent)
				return
			case 'F2':
				handled()
				setEditing({ id, isNew: false })
				return
			case 'Delete':
				handled()
				trash(id)
				return
			case 'ContextMenu':
				handled()
				openMenu(id, el)
				return
			case 'F10':
				if (event.shiftKey) {
					handled()
					openMenu(id, el)
				}
				return
		}
		if (event.key.length === 1 && !event.shiftKey) {
			const now = Date.now()
			const text = now - typed.current.at < 700 ? typed.current.text + event.key : event.key
			typed.current = { text, at: now }
			const titles = rows.map((r) => titleOf(r.node))
			const found = nextByLetter(titles, text.length > 1 ? index - 1 : index, text)
			if (found >= 0) focusAt(found)
		}
	}

	// ------------------------------------------------------------------ dragging

	const rowsRef = useRef<FlatRow[]>(rows)
	rowsRef.current = rows
	const moveRef = useRef(move)
	moveRef.current = move
	const hasRows = rows.length > 0

	// The sheet gets its size only once it is shown, after the panel has mounted: the row of the
	// caret's scene is brought into view then, and what a long tree draws follows the list.
	const measureRef = useRef(measure)
	measureRef.current = measure
	// biome-ignore lint/correctness/useExhaustiveDependencies: reads the latest state through refs.
	useEffect(() => {
		const list = listRef.current
		if (!list || typeof ResizeObserver === 'undefined') return
		let shown = false
		const observer = new ResizeObserver(() => {
			if (!list.clientHeight) {
				shown = false
				return
			}
			if (!shown) {
				shown = true
				const id = navigator.current()?.sceneId
				const el = id ? rowElement(id) : null
				if (el) ensureVisible(el)
			}
			measureRef.current()
		})
		observer.observe(list)
		return () => observer.disconnect()
	}, [hasRows])
	// biome-ignore lint/correctness/useExhaustiveDependencies: hooks read the latest state through refs.
	useEffect(() => {
		const list = listRef.current
		if (!list) return
		return attachDrag(list, {
			target(dragged, over, fraction) {
				const node = store.node(over)
				if (!node) return null
				const flat = rowsRef.current.find((r) => r.node.id === over)
				const zone = zoneAt(node.kind, fraction, !!flat?.expanded && !!flat.hasChildren)
				return placementFor(store, dragged, over, zone) ? { id: over, zone } : null
			},
			start(id) {
				setDragId(id)
				const node = store.node(id)
				if (node) announce(t('tree.dragStarted', { title: titleOf(node) }))
			},
			hover: setDrop,
			drop(id, target) {
				if (!target) {
					const node = store.node(id)
					if (node) announce(t('tree.cannotMove', { title: titleOf(node) }))
					return
				}
				void moveRef.current(id, placementFor(store, id, target.id, target.zone))
			},
			end() {
				setDragId(null)
				setDrop(null)
			},
		})
	}, [hasRows, store])

	// ------------------------------------------------------------------ the row menu

	useLayoutEffect(() => {
		const el = menuRef.current
		if (!menu || !el) return
		if (!el.matches(':popover-open')) el.showPopover()
		const width = el.offsetWidth
		const height = el.offsetHeight
		const margin = 8
		const left = Math.max(
			margin,
			Math.min(menu.rect.right - width, window.innerWidth - width - margin),
		)
		const below = menu.rect.bottom + 4
		const top =
			below + height + margin > window.innerHeight
				? Math.max(margin, menu.rect.top - height - 4)
				: below
		el.style.left = `${left}px`
		el.style.top = `${top}px`
		el.querySelector<HTMLElement>('button')?.focus()
	}, [menu])

	const menuNode = menu ? store.node(menu.id) : undefined
	const anchor = selectedId ?? current

	const total = store.totalWords()
	const trashCount = trashRoots(store.trashed(), store.node).length
	const tabbable =
		rows.find((r) => r.node.id === focusId)?.node.id ??
		rows.find((r) => r.node.id === current)?.node.id ??
		rows[0]?.node.id

	// What must stay in the DOM of a long tree, wherever the list is scrolled.
	const pinned = [
		tabbable,
		current,
		editing?.id,
		dragId,
		menu?.id,
		pendingFocus.current,
		scrollTarget.current,
	].map((id) => (id ? rows.findIndex((r) => r.node.id === id) : -1))
	// Before the list is measured: a screenful around the row the panel opens at.
	const opensAt = Math.max(0, pinned[1] ?? 0)
	const [first, last] = range ?? [opensAt - 2 * OVERSCAN, opensAt + 2 * OVERSCAN]
	const drawn = slices(rows.length, first, last, pinned)

	return (
		<div className="fj-tree">
			<div className="fj-tree__bar">
				<button type="button" className="fj-button" onClick={() => void create('scene', anchor)}>
					{t('tree.newScene')}
				</button>
				<button type="button" className="fj-button" onClick={() => void create('folder', anchor)}>
					{t('tree.newFolder')}
				</button>
			</div>
			{rows.length > 0 ? (
				<div
					ref={listRef}
					role="tree"
					aria-label={t('tree.label')}
					className="fj-tree__list"
					onKeyDown={onKeyDown}
					onScroll={measure}
				>
					{drawn.map((slice) => {
						if ('gap' in slice) {
							return (
								<div
									key={`gap-${slice.after}`}
									role="presentation"
									style={{ height: `calc(${slice.gap} * var(--tree-row))` }}
								/>
							)
						}
						const row = rows[slice.index] as FlatRow
						return (
							<RowView
								key={row.node.id}
								node={row.node}
								level={row.level}
								position={row.position}
								size={row.size}
								expanded={row.expanded}
								words={counts.get(row.node.id) ?? 0}
								selected={row.node.id === current}
								tabbable={row.node.id === tabbable}
								editing={editing?.id === row.node.id}
								drop={drop?.id === row.node.id ? drop.zone : null}
								dragging={dragId === row.node.id}
								api={api}
							/>
						)
					})}
				</div>
			) : (
				<p className="fj-tree__empty">{t('tree.empty')}</p>
			)}
			<div className="fj-tree__foot">
				<button
					type="button"
					className="fj-button fj-button--quiet"
					onClick={() => setTrashOpen(true)}
				>
					{t('tree.trashButton', { count: trashCount })}
				</button>
				<span className="fj-tree__total">{t('tree.totalWords', { words: wordsText(total) })}</span>
			</div>
			<div className="fj-tree__live" role="status" aria-live="polite">
				{announcement}
			</div>
			<div
				ref={menuRef}
				popover="auto"
				className="fj-menu"
				onToggle={(event) => {
					if ((event.nativeEvent as ToggleEvent).newState !== 'closed') return
					const id = menu?.id
					setMenu(null)
					const active = document.activeElement
					if (id && (active === document.body || menuRef.current?.contains(active))) {
						pendingFocus.current = id
					}
				}}
			>
				{menu && menuNode ? (
					<>
						<MenuItem onSelect={() => void create('scene', menu.id)}>{t('tree.newScene')}</MenuItem>
						<MenuItem onSelect={() => void create('folder', menu.id)}>
							{t('tree.newFolder')}
						</MenuItem>
						<MenuItem onSelect={() => setEditing({ id: menu.id, isNew: false })}>
							{t('tree.rename')}
						</MenuItem>
						<MenuItem onSelect={() => setDetails(menu.id)}>{t('tree.details')}</MenuItem>
						{menuNode.kind === 'scene' && menu.id === current ? (
							<MenuItem onSelect={() => void splitAtCaret(project)}>{t('tree.split')}</MenuItem>
						) : null}
						{menuNode.kind === 'scene' && store.indexOf(menu.id) > 0 ? (
							<MenuItem onSelect={() => void mergeWithPrevious(project, menu.id)}>
								{t('tree.merge')}
							</MenuItem>
						) : null}
						{MOVE_ITEMS.map(({ move: direction, label }) =>
							planKeyMove(store, menu.id, direction) ? (
								<MenuItem
									key={direction}
									onSelect={() => void move(menu.id, planKeyMove(store, menu.id, direction))}
								>
									{t(label)}
								</MenuItem>
							) : null,
						)}
						<MenuItem danger onSelect={() => trash(menu.id)}>
							{t('tree.trash')}
						</MenuItem>
					</>
				) : null}
			</div>
			{details ? <Details id={details} onClose={() => setDetails(null)} /> : null}
			{trashOpen ? <TrashDialog onClose={() => setTrashOpen(false)} /> : null}
		</div>
	)
}

interface RowProps {
	node: NodeRow
	level: number
	position: number
	size: number
	expanded: boolean
	words: number
	selected: boolean
	tabbable: boolean
	editing: boolean
	drop: DropTarget['zone'] | null
	dragging: boolean
	api: RefObject<Api>
}

const RowView = memo(function RowView(props: RowProps) {
	const { node, level, position, size, expanded, words, selected, tabbable, editing, api } = props
	const folder = node.kind === 'folder'
	const title = titleOf(node)
	const status = node.status === 'none' ? null : t(`status.${node.status}`)
	const detail = [status, wordsText(words)].filter(Boolean).join(', ')
	const titleId = `fj-tree-title-${node.id}`
	const detailId = `fj-tree-detail-${node.id}`
	const className = ['fj-tree__row', selected && 'is-current', props.dragging && 'is-dragging']
		.filter(Boolean)
		.join(' ')
	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: the tree handles keys on its container.
		<div
			role="treeitem"
			className={className}
			style={{ '--level': level - 1 } as CSSProperties}
			data-node-id={node.id}
			data-kind={node.kind}
			data-drop={props.drop ?? undefined}
			aria-level={level}
			aria-posinset={position}
			aria-setsize={size}
			aria-expanded={folder ? expanded : undefined}
			aria-selected={selected}
			aria-labelledby={editing ? undefined : `${titleId} ${detailId}`}
			aria-label={editing ? title : undefined}
			tabIndex={tabbable ? 0 : -1}
			onClick={(event) => api.current.click(node.id, event)}
			onDoubleClick={(event) => {
				if (!(event.target as Element).closest('button, input')) api.current.rename(node.id)
			}}
			onFocus={(event) => {
				if (event.target === event.currentTarget) api.current.focused(node.id)
			}}
		>
			<span
				className="fj-tree__twist"
				aria-hidden="true"
				data-folder={folder ? '' : undefined}
				data-open={folder && expanded ? '' : undefined}
				onClick={(event) => {
					if (!folder) return
					event.stopPropagation()
					api.current.toggle(node.id)
				}}
			></span>
			<span className="fj-tree__icon" aria-hidden="true" data-kind={node.kind} />
			{editing ? (
				<RenameInput
					initial={node.title}
					onCommit={(value) => api.current.commit(node.id, value)}
					onCancel={() => api.current.cancel(node.id)}
				/>
			) : (
				<span className="fj-tree__title" id={titleId}>
					{title}
				</span>
			)}
			{status ? (
				<span
					className="fj-tree__status"
					aria-hidden="true"
					data-status={node.status}
					title={status}
				/>
			) : null}
			<span className="fj-tree__words" aria-hidden="true" data-words={numbers.format(words)} />
			<span id={detailId} hidden>
				{detail}
			</span>
			<button
				type="button"
				className="fj-tree__button fj-tree__handle"
				data-handle=""
				tabIndex={-1}
				aria-label={t('tree.drag', { title })}
			></button>
			<button
				type="button"
				className="fj-tree__button fj-tree__more"
				tabIndex={-1}
				aria-label={t('tree.actions', { title })}
				onClick={(event) => {
					event.stopPropagation()
					api.current.menu(node.id, event.currentTarget)
				}}
			></button>
		</div>
	)
})

function RenameInput({
	initial,
	onCommit,
	onCancel,
}: {
	initial: string
	onCommit: (title: string) => void
	onCancel: () => void
}) {
	const input = useRef<HTMLInputElement>(null)
	const finished = useRef(false)
	useEffect(() => {
		input.current?.focus()
		input.current?.select()
	}, [])
	const finish = (save: boolean) => {
		if (finished.current) return
		finished.current = true
		if (save) onCommit(input.current?.value ?? initial)
		else onCancel()
	}
	return (
		<input
			ref={input}
			className="fj-tree__rename"
			aria-label={t('tree.renameField')}
			defaultValue={initial}
			onClick={(event) => event.stopPropagation()}
			onKeyDown={(event) => {
				if (event.key === 'Enter') {
					event.preventDefault()
					finish(true)
				} else if (event.key === 'Escape') {
					event.preventDefault()
					event.stopPropagation()
					finish(false)
				}
				event.stopPropagation()
			}}
			onBlur={() => finish(true)}
		/>
	)
}
