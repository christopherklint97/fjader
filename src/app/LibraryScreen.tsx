// The library: the projects on this device. Package 04 fills it.
import { t } from '../i18n'

export function LibraryScreen() {
	return (
		<main className="fj-library" aria-labelledby="library-heading">
			<h2 id="library-heading" className="fj-library__heading">
				{t('library.heading')}
			</h2>
			<p className="fj-library__empty">{t('library.empty')}</p>
		</main>
	)
}
