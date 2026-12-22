// Back, forward, quick open and bookmarks, in the top bar (docs/specs/10-navigation.md).
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react'
import { t } from '../../i18n'
import { whenIdle } from '../../platform/idle'
import { shortcutLabel, useShortcut } from '../../platform/shortcuts'
import { useProject } from '../../project'
import { BookmarksMenu } from './BookmarksMenu'
import { Icon } from './Icon'
import { recentScenes } from './recent'
import './navigation.css'

// Quick open is its own chunk: the writer rarely opens it in the first moments, and the project
// opens sooner without it. It is fetched once the browser is idle, so the first use is not slow.
const loadQuickOpen = () => import('./QuickOpen')
const QuickOpen = lazy(() => loadQuickOpen().then((m) => ({ default: m.QuickOpen })))

export function NavigationControls() {
	const { navigator } = useProject()
	const [quickOpen, setQuickOpen] = useState(false)
	// Mounted from the first use on; until then the dialog does not exist.
	const [used, setUsed] = useState(false)
	const canBack = useSyncExternalStore(navigator.subscribe, navigator.canGoBack)
	const canForward = useSyncExternalStore(navigator.subscribe, navigator.canGoForward)

	// Starts following the writer from scene to scene as soon as the project is open.
	useEffect(() => {
		recentScenes(navigator)
		return whenIdle(() => void loadQuickOpen())
	}, [navigator])

	const toggleQuickOpen = () => {
		setUsed(true)
		setQuickOpen((open) => !open)
	}
	useShortcut('nav.quickOpen', toggleQuickOpen)
	useShortcut('nav.back', () => navigator.back(), canBack && !quickOpen)
	useShortcut('nav.forward', () => navigator.forward(), canForward && !quickOpen)

	return (
		<div className="fj-nav">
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
				onClick={() => {
					setUsed(true)
					setQuickOpen(true)
				}}
			>
				<Icon d="M9 3a6 6 0 1 0 0 12A6 6 0 0 0 9 3zm4.5 10.5L17 17" />
			</button>
			<BookmarksMenu />
			{used ? (
				<Suspense fallback={null}>
					<QuickOpen open={quickOpen} onClose={() => setQuickOpen(false)} />
				</Suspense>
			) : null}
		</div>
	)
}
