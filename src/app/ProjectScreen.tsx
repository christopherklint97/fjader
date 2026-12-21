// One open project. Package 04 fills it.
import { t } from '../i18n'

export function ProjectScreen({ projectId }: { projectId: string }) {
	return (
		<main className="fj-project" aria-labelledby="project-heading">
			<h2 id="project-heading">{t('project.heading')}</h2>
			<p>{t('project.loading', { id: projectId })}</p>
		</main>
	)
}
