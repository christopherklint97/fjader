// The action of the bookmark shortcut and of the menu's first item.
import { useCallback } from 'react'
import { t } from '../../i18n'
import { useProject } from '../../project'
import { showToast } from '../../ui/toasts'
import { toggleBookmark } from './bookmarks'

/** Adds or removes the bookmark at the caret, and says which. */
export function useToggleBookmark(): () => void {
	const project = useProject()
	return useCallback(() => {
		toggleBookmark(project).then(
			(result) => {
				if (result === 'none') showToast(t('bookmarks.noCaret'))
				else showToast(t(result === 'added' ? 'bookmarks.added' : 'bookmarks.removed'))
			},
			(error: unknown) =>
				showToast(
					t('bookmarks.failed', {
						message: error instanceof Error ? error.message : String(error),
					}),
				),
		)
	}, [project])
}
