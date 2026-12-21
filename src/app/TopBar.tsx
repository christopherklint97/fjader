// The top bar every screen starts with. Each screen fills it; the update notice always ends it
// (docs/specs/02-pwa-updates.md).
import type { ReactNode } from 'react'
import { t } from '../i18n'
import { routeHref } from './route'
import { UpdateNotice } from './UpdateNotice'

export function TopBar({ children }: { children: ReactNode }) {
	return (
		<header className="fj-topbar">
			{children}
			<UpdateNotice />
		</header>
	)
}

/** The way back to the library, at the start of a project's top bar. On a narrow screen only the
 * arrow shows; the name stays for screen readers. */
export function BackToLibrary() {
	return (
		<a className="fj-topbar__back" href={routeHref({ screen: 'library' })}>
			<span aria-hidden="true">‹</span>
			<span className="fj-topbar__back-text">{t('library.heading')}</span>
		</a>
	)
}
