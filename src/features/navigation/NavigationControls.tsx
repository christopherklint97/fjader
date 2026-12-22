// Back, forward, quick open and bookmarks, in the top bar (docs/specs/10-navigation.md).
import { useEffect, useState, useSyncExternalStore } from 'react'
import { t } from '../../i18n'
import { shortcutLabel, useShortcut } from '../../platform/shortcuts'
import { useProject } from '../../project'
import { BookmarksMenu } from './BookmarksMenu'
import { Icon } from './Icon'
import { QuickOpen } from './QuickOpen'
import { recentScenes } from './recent'
import './navigation.css'

export function NavigationControls() {
	const { navigator } = useProject()
	const [quickOpen, setQuickOpen] = useState(false)
	const canBack = useSyncExternalStore(navigator.subscribe, navigator.canGoBack)
	const canForward = useSyncExternalStore(navigator.subscribe, navigator.canGoForward)

	// Starts following the writer from scene to scene as soon as the project is open.
	useEffect(() => {
		recentScenes(navigator)
	}, [navigator])

	useShortcut('nav.quickOpen', () => setQuickOpen((open) => !open))
	useShortcut('nav.back', () => navigator.back(), canBack && !quickOpen)
	useShortcut('nav.forward', () => navigator.forward(), canForward && !quickOpen)

	return (
		<div className="fj-nav" role="group" aria-label={t('nav.group')}>
			<button
				type="button"
				className="fj-button fj-button--icon fj-nav__button"
				aria-label={t('nav.back')}
				title={`${t('nav.back')} (${shortcutLabel('nav.back')})`}
				disabled={!canBack}
				onClick={() => navigator.back()}
			>
				<Icon d="M16 10H4m6-6l-6 6 6 6" />
			</button>
			<button
				type="button"
				className="fj-button fj-button--icon fj-nav__button"
				aria-label={t('nav.forward')}
				title={`${t('nav.forward')} (${shortcutLabel('nav.forward')})`}
				disabled={!canForward}
				onClick={() => navigator.forward()}
			>
				<Icon d="M4 10h12m-6-6l6 6-6 6" />
			</button>
			<button
				type="button"
				className="fj-button fj-button--icon fj-nav__button"
				aria-label={t('quickOpen.title')}
				title={`${t('quickOpen.title')} (${shortcutLabel('nav.quickOpen')})`}
				onClick={() => setQuickOpen(true)}
			>
				<Icon d="M9 3a6 6 0 1 0 0 12A6 6 0 0 0 9 3zm4.5 10.5L17 17" />
			</button>
			<BookmarksMenu />
			<QuickOpen open={quickOpen} onClose={() => setQuickOpen(false)} />
		</div>
	)
}
