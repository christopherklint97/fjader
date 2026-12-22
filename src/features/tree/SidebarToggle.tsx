// The button in the top bar that shows and hides the sidebar (the sheet when narrow), and the
// shortcuts of the tree: `view.sidebar`, `scene.new` and `scene.split`. It is always mounted, so
// the shortcuts work with the tree closed.
import { t } from '../../i18n'
import { useNarrow } from '../../platform/env'
import { shortcutLabel, useShortcut } from '../../platform/shortcuts'
import { useProject } from '../../project'
import { newSceneAtCaret, splitAtCaret } from './actions'
import { toggleSidebar, useSidebarOpen } from './sidebar'

export function SidebarToggle() {
	const project = useProject()
	const narrow = useNarrow()
	const open = useSidebarOpen(narrow)
	useShortcut('view.sidebar', toggleSidebar)
	useShortcut('scene.new', () => void newSceneAtCaret(project))
	useShortcut('scene.split', () => void splitAtCaret(project))
	return (
		<button
			type="button"
			className="fj-button fj-button--quiet"
			aria-expanded={open}
			title={`${t('tree.toggle')} (${shortcutLabel('view.sidebar')})`}
			onClick={toggleSidebar}
		>
			{t('tree.toggle')}
		</button>
	)
}
