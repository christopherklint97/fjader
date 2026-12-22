// The bookmarks menu in the top bar, and the shortcut that adds or removes a bookmark at the caret
// (docs/specs/10-navigation.md). The menu's content is a chunk of its own, fetched when the menu is
// first opened (or at idle), so that the project opens sooner.
import { lazy, Suspense, useEffect } from 'react'
import { t } from '../../i18n'
import { whenIdle } from '../../platform/idle'
import { useShortcut } from '../../platform/shortcuts'
import { Menu } from '../../ui/Menu'
import { Icon } from './Icon'
import { useToggleBookmark } from './use-toggle-bookmark'

const loadPanel = () => import('./BookmarksPanel')
const BookmarksPanel = lazy(() => loadPanel().then((m) => ({ default: m.BookmarksPanel })))

/** The bookmarks button in the top bar, and the shortcut that adds or removes a bookmark. */
export function BookmarksMenu() {
	const toggle = useToggleBookmark()
	// Not behind a modal dialog (quick open): it would change a bookmark the writer cannot see.
	useShortcut('bookmark.toggle', () => {
		if (!document.querySelector('dialog[open]')) toggle()
	})
	useEffect(() => whenIdle(() => void loadPanel()), [])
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
