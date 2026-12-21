// The toast region: a polite live region that is always in the page, so that screen readers
// announce each message as it is added (architecture.md section 14).
import { useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { currentToasts, dismissToast, subscribeToasts } from './toasts'

export { dismissToast, showToast } from './toasts'

export function Toasts() {
	const items = useSyncExternalStore(subscribeToasts, currentToasts, currentToasts)
	return (
		<div className="fj-toasts" role="status" aria-live="polite">
			{items.map((item) => (
				<div key={item.id} className="fj-toast">
					<span>{item.message}</span>
					<button type="button" className="fj-button" onClick={() => dismissToast(item.id)}>
						{t('toast.dismiss')}
					</button>
				</div>
			))}
		</div>
	)
}
