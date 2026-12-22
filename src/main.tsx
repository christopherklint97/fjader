// The entry.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { lastProject, startHash } from './app/last-project'
import { parseRoute } from './app/route'
import { startUpdates } from './sw/page'
import './ui/tokens.css'
import './ui/ui.css'
import './app/app.css'
import './editor/editor.css'

// Starting without a route opens the project that was open last (docs/specs/04-project-state.md).
const start = startHash(location.hash, lastProject())
if (start !== location.hash) history.replaceState(null, '', start)

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')
createRoot(root).render(
	<StrictMode>
		<App />
	</StrictMode>,
)

// The update flow (architecture.md section 11). A project is open while the route names one.
startUpdates({ projectOpen: () => parseRoute(location.hash).screen === 'project' })
