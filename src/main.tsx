// The entry. Package 03 starts storage here. (throwaway)
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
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
