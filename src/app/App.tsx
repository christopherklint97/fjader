import { useEffect } from 'react'
import { Toasts } from '../ui/Toast'
import { ErrorBoundary } from './ErrorBoundary'
import { LibraryScreen } from './LibraryScreen'
import { ProjectScreen } from './ProjectScreen'
import { useRoute } from './route'

/** Marked once, when the shell first renders; the performance tests read it. */
export const FIRST_RENDER_MARK = 'fjader:first-render'

/** Each screen renders its own top bar (TopBar.tsx), which ends with the update notice. */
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
