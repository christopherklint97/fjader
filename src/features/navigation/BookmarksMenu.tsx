// The bookmarks menu in the top bar, and the shortcut that adds or removes a bookmark at the caret
// (docs/specs/10-navigation.md). The menu's content is a chunk of its own, fetched when the menu is
// first opened (or at idle), so that the project opens sooner.
import { lazy, Suspense, useEffect } from 'react'
import { t } from '../../i18n'
import { useNarrow } from '../../platform/env'
import { useShortcut } from '../../platform/shortcuts'
import { Menu } from '../../ui/Menu'
import { Icon } from './Icon'
import { whenIdle } from './idle'
import { useToggleBookmark } from './use-toggle-bookmark'

const loadPanel = () => import('./BookmarksPanel')
const BookmarksPanel = lazy(() => loadPanel().then((m) => ({ default: m.BookmarksPanel })))

/** Fetches the panel once the browser is idle, so that the first opening is not slow. */
function usePreloadPanel(enabled: boolean) {
	useEffect(() => (enabled ? whenIdle(() => void loadPanel()) : undefined), [enabled])
}

/** The bookmarks button in the top bar, and the shortcut that adds or removes a bookmark. On a
 * phone the top bar has no room for the button: the project menu holds the bookmarks instead
 * (BookmarksMenuSection). */
export function BookmarksMenu() {
	const toggle = useToggleBookmark()
	const narrow = useNarrow()
	useShortcut('bookmark.toggle', toggle)
	usePreloadPanel(!narrow)
	if (narrow) return null
	return (
		<Menu
			label={t('bookmarks.menu')}
			button={<Icon d="M6 3h8a1 1 0 0 1 1 1v13l-5-3.5L5 17V4a1 1 0 0 1 1-1z" />}
			buttonClassName="fj-button fj-button--icon fj-nav__button"
		>
			<Suspense fallback={null}>
				<BookmarksPanel />
			</Suspense>
		</Menu>
	)
}

/** The bookmarks inside the project menu, on a phone only. */
export function BookmarksMenuSection() {
	const narrow = useNarrow()
	usePreloadPanel(narrow)
	if (!narrow) return null
	return (
		<>
			<p className="fj-bm__heading">{t('bookmarks.menu')}</p>
			<Suspense fallback={null}>
				<BookmarksPanel />
			</Suspense>
		</>
	)
}
