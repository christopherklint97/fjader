// The bookmarks menu in the top bar, and the shortcut that adds or removes a bookmark at the caret
// (docs/specs/10-navigation.md).
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import { useNarrow } from '../../platform/env'
import { useShortcut } from '../../platform/shortcuts'
import { type Project, useProject } from '../../project'
import { Menu, MenuItem } from '../../ui/Menu'
import { showToast } from '../../ui/toasts'
import {
	type BookmarkEntry,
	caretHasBookmark,
	goToBookmark,
	loadEntries,
	toggleBookmark,
} from './bookmarks'
import { Icon } from './Icon'

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Adds or removes the bookmark at the caret, and says which. */
export function useToggleBookmark(): () => void {
	const project = useProject()
	return useCallback(() => {
		toggleBookmark(project).then(
			(result) => {
				if (result === 'none') showToast(t('bookmarks.noCaret'))
				else showToast(t(result === 'added' ? 'bookmarks.added' : 'bookmarks.removed'))
			},
			(error: unknown) => showToast(t('bookmarks.failed', { message: message(error) })),
		)
	}, [project])
}

function nameOf(entry: BookmarkEntry): string {
	return entry.bookmark.label || entry.sceneTitle || t('editor.untitledScene')
}

function Row({
	entry,
	project,
	editing,
	onEdit,
	onChanged,
}: {
	entry: BookmarkEntry
	project: Project
	editing: boolean
	onEdit: (id: string | null) => void
	onChanged: (id: string) => void
}) {
	const { bookmark } = entry
	const name = nameOf(entry)
	const fail = (error: unknown) => showToast(t('bookmarks.failed', { message: message(error) }))

	if (editing) {
		const save = (event: FormEvent<HTMLFormElement>) => {
			event.preventDefault()
			const label = String(new FormData(event.currentTarget).get('label') ?? '').trim()
			project.storage.putBookmark({ ...bookmark, label: label.slice(0, 200) }).then(() => {
				onEdit(null)
				onChanged(bookmark.id)
			}, fail)
		}
		return (
			<li className="fj-bm__row" data-bookmark={bookmark.id}>
				<form className="fj-bm__edit" onSubmit={save}>
					<input
						name="label"
						className="fj-input"
						aria-label={t('bookmarks.nameLabel')}
						defaultValue={bookmark.label}
						maxLength={200}
						ref={(el) => el?.focus()}
					/>
					<button type="submit" className="fj-button">
						{t('bookmarks.save')}
					</button>
				</form>
			</li>
		)
	}

	return (
		<li className="fj-bm__row" data-bookmark={bookmark.id}>
			<button
				type="button"
				className="fj-menu__item fj-bm__go"
				onClick={(event) => {
					event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()
					goToBookmark(project, bookmark)
				}}
			>
				<span className="fj-bm__name">{name}</span>
				<span className="fj-bm__meta">
					{bookmark.label
						? entry.sceneTitle || t('editor.untitledScene')
						: entry.excerpt || t('bookmarks.emptyParagraph')}
				</span>
			</button>
			<button
				type="button"
				className="fj-button fj-button--icon fj-bm__act"
				aria-label={t('bookmarks.renameFor', { name })}
				onClick={() => onEdit(bookmark.id)}
			>
				<Icon d="M4 16l1-4 8-8 3 3-8 8zM11 6l3 3" />
			</button>
			<button
				type="button"
				className="fj-button fj-button--icon fj-bm__act"
				aria-label={t('bookmarks.deleteFor', { name })}
				onClick={() => {
					project.storage.deleteBookmark(bookmark.id).then(() => onChanged(bookmark.id), fail)
				}}
			>
				<Icon d="M5 5l10 10M15 5L5 15" />
			</button>
		</li>
	)
}

/** What the bookmarks menu holds: add or remove at the caret, and the list with rename and
 * delete. Loads when the menu around it opens. */
function BookmarksPanel() {
	const project = useProject()
	const toggle = useToggleBookmark()
	const root = useRef<HTMLDivElement>(null)
	const [entries, setEntries] = useState<BookmarkEntry[] | null>(null)
	const [here, setHere] = useState(false)
	const [editing, setEditing] = useState<string | null>(null)
	const [refocus, setRefocus] = useState<string | null>(null)

	const refresh = useCallback(async () => {
		try {
			const loaded = await loadEntries(project)
			setEntries(loaded)
			setHere(
				await caretHasBookmark(
					project,
					loaded.map((e) => e.bookmark),
				),
			)
		} catch (error) {
			showToast(t('bookmarks.failed', { message: message(error) }))
		}
	}, [project])

	// The menu around the panel is a popover: load when it opens, drop a rename when it closes.
	useEffect(() => {
		const popover = root.current?.closest<HTMLElement>('[popover]')
		if (!popover) return
		const onToggle = (event: Event) => {
			setEditing(null)
			if ((event as ToggleEvent).newState === 'open') void refresh()
		}
		popover.addEventListener('toggle', onToggle)
		return () => popover.removeEventListener('toggle', onToggle)
	}, [refresh])

	// After a rename or a delete the row it happened in is gone or rebuilt: focus stays in the menu.
	useEffect(() => {
		if (refocus === null || entries === null) return
		const row = root.current?.querySelector<HTMLElement>(`[data-bookmark="${CSS.escape(refocus)}"]`)
		;(row ?? root.current)?.querySelector<HTMLElement>('button')?.focus()
		setRefocus(null)
	}, [refocus, entries])

	return (
		<div className="fj-bm" ref={root}>
			<MenuItem onSelect={toggle}>{t(here ? 'bookmarks.remove' : 'bookmarks.add')}</MenuItem>
			{entries?.length === 0 ? <p className="fj-bm__none">{t('bookmarks.none')}</p> : null}
			{entries && entries.length > 0 ? (
				<ul className="fj-bm__list" aria-label={t('bookmarks.list')}>
					{entries.map((entry) => (
						<Row
							key={entry.bookmark.id}
							entry={entry}
							project={project}
							editing={editing === entry.bookmark.id}
							onEdit={setEditing}
							onChanged={(id) => {
								setRefocus(id)
								void refresh()
							}}
						/>
					))}
				</ul>
			) : null}
		</div>
	)
}

/** The bookmarks button in the top bar, and the shortcut that adds or removes a bookmark. On a
 * phone the top bar has no room for the button: the project menu holds the bookmarks instead
 * (BookmarksMenuSection). */
export function BookmarksMenu() {
	const toggle = useToggleBookmark()
	const narrow = useNarrow()
	useShortcut('bookmark.toggle', toggle)
	if (narrow) return null
	return (
		<Menu
			label={t('bookmarks.menu')}
			button={<Icon d="M6 3h8a1 1 0 0 1 1 1v13l-5-3.5L5 17V4a1 1 0 0 1 1-1z" />}
			buttonClassName="fj-button fj-button--icon fj-nav__button"
		>
			<BookmarksPanel />
		</Menu>
	)
}

/** The bookmarks inside the project menu, on a phone only. */
export function BookmarksMenuSection() {
	if (!useNarrow()) return null
	return (
		<>
			<p className="fj-bm__heading">{t('bookmarks.menu')}</p>
			<BookmarksPanel />
		</>
	)
}
