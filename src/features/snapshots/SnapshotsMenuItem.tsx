// "Snapshots" in the project menu and the shortcut that takes a snapshot of the current scene.
import { t } from '../../i18n'
import { useShortcut } from '../../platform/shortcuts'
import { useProject } from '../../project'
import { MenuItem } from '../../ui/Menu'
import { openPanel } from '../../ui/panels'
import { showToast } from '../../ui/toasts'
import { snapshotsChanged } from './use-snapshots'

export function SnapshotsMenuItem() {
	return <MenuItem onSelect={() => openPanel('snapshots')}>{t('snapshots.menu')}</MenuItem>
}

/** Registers `snapshot.create`: an unnamed manual snapshot of the scene holding the caret, with a
 * toast, without opening the panel. */
export function SnapshotShortcut() {
	const { navigator, storage, store } = useProject()
	useShortcut('snapshot.create', () => {
		const sceneId = navigator.current()?.sceneId
		if (!sceneId || store.node(sceneId)?.kind !== 'scene') {
			showToast(t('snapshots.noScene'))
			return
		}
		storage.createSnapshot(sceneId, 'manual').then(
			() => {
				showToast(t('snapshots.taken'))
				snapshotsChanged()
			},
			(error: unknown) =>
				showToast(
					t('snapshots.takeFailed', {
						message: error instanceof Error ? error.message : String(error),
					}),
				),
		)
	})
	return null
}
