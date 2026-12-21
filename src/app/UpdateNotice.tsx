// "A new version is ready" (docs/specs/02-pwa-updates.md). The region is always in the page so
// that the message is announced when it appears; it sits in the layout under the top bar, so it
// never covers the text, and it never takes focus.
import { useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { applyUpdate, subscribeUpdates, updateReady } from '../sw/page'

export function UpdateNotice() {
	const ready = useSyncExternalStore(subscribeUpdates, updateReady, () => false)
	return (
		<div className="fj-update" role="status" aria-live="polite">
			{ready ? (
				<div className="fj-update__bar">
					<span>{t('update.ready')}</span>
					<button
						type="button"
						className="fj-button fj-button--primary"
						onClick={() => void applyUpdate()}
					>
						{t('update.now')}
					</button>
				</div>
			) : null}
		</div>
	)
}
