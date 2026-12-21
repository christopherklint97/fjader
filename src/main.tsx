// The entry. Package 03 starts storage here.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { parseRoute } from './app/route'
import { startUpdates } from './sw/page'
import './ui/tokens.css'
import './ui/ui.css'
import './app/app.css'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')
createRoot(root).render(
	<StrictMode>
		<App />
	</StrictMode>,
)

// The update flow (architecture.md section 11). A project is open while the route names one.
startUpdates({ projectOpen: () => parseRoute(location.hash).screen === 'project' })
