// "A new version is ready" (docs/specs/02-pwa-updates.md). The region is always in the page so
// that the message is announced when it appears. It sits at the end of the top bar, so it neither
// covers the text nor moves it when it appears, and it never takes focus.
import { useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { applyUpdate, subscribeUpdates, updateReady } from '../sw/page'

export function UpdateNotice() {
	const ready = useSyncExternalStore(subscribeUpdates, updateReady, () => false)
	return (
		<div className="fj-update" role="status" aria-live="polite">
			{ready ? (
				<div className="fj-update__bar">
					<span className="fj-update__text">{t('update.ready')}</span>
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
