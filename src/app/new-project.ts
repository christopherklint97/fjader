// A project the library asked for and the project screen creates: the library picks the id and
// navigates to it, and the project screen opens it with these details (docs/specs/04-project-
// state.md, "Library").
import type { NewProject, ProjectId } from '../model/types'

const pending = new Map<ProjectId, NewProject>()

export function requestNewProject(id: ProjectId, project: NewProject): void {
	pending.set(id, project)
}

/** The details of a project still to be created, or undefined. */
export function newProjectFor(id: ProjectId): NewProject | undefined {
	return pending.get(id)
}

/** Called once the project exists. */
export function projectCreated(id: ProjectId): void {
	pending.delete(id)
}

/** Languages offered for a new project; the browser's own is added when it is not listed. */
export const LANGUAGES = ['en', 'sv', 'da', 'nb', 'fi', 'de', 'nl', 'fr', 'es', 'it', 'pt', 'pl']

/** The language options, each named in its own language where the browser knows it. */
export function languageOptions(browser: string): { value: string; label: string }[] {
	const values = LANGUAGES.includes(browser) ? LANGUAGES : [browser, ...LANGUAGES]
	return values.map((value) => {
		try {
			const name = new Intl.DisplayNames([value], { type: 'language' }).of(value) ?? value
			return { value, label: name.charAt(0).toLocaleUpperCase(value) + name.slice(1) }
		} catch {
			return { value, label: value }
		}
	})
}
