import { useEffect } from 'react'
import { t } from '../i18n'
import { Toasts } from '../ui/Toast'
import { ErrorBoundary } from './ErrorBoundary'
import { LibraryScreen } from './LibraryScreen'
import { ProjectScreen } from './ProjectScreen'
import { routeHref, useRoute } from './route'
import { UpdateNotice } from './UpdateNotice'

/** Marked once, when the shell first renders; the performance tests read it. */
export const FIRST_RENDER_MARK = 'fjader:first-render'

export function App() {
	const route = useRoute()

	useEffect(() => {
		if (performance.getEntriesByName(FIRST_RENDER_MARK).length === 0) {
			performance.mark(FIRST_RENDER_MARK)
		}
	}, [])

	return (
		<ErrorBoundary>
			<div className="fj-shell">
				<header className="fj-topbar">
					<h1 className="fj-topbar__title">
						<a href={routeHref({ screen: 'library' })}>{t('app.name')}</a>
					</h1>
					<UpdateNotice />
				</header>
				{route.screen === 'project' ? (
					<ProjectScreen key={route.projectId} projectId={route.projectId} />
				) : (
					<LibraryScreen />
				)}
			</div>
			<Toasts />
		</ErrorBoundary>
	)
}
