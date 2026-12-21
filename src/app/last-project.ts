// The project that was open last (localStorage `fjader.lastProject`), so that starting the app
// opens it again (docs/specs/04-project-state.md, "Start").
import { routeHref } from './route'

export const LAST_PROJECT_KEY = 'fjader.lastProject'

function storage(): Storage | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage
	} catch {
		return null
	}
}

export function lastProject(): string | null {
	try {
		return storage()?.getItem(LAST_PROJECT_KEY) ?? null
	} catch {
		return null
	}
}

export function setLastProject(id: string): void {
	try {
		storage()?.setItem(LAST_PROJECT_KEY, id)
	} catch {
		// Storage that refuses writes only costs the reopen at the next start.
	}
}

/** Forgets the last project; with an id, only when it is that project. */
export function clearLastProject(id?: string): void {
	try {
		const s = storage()
		if (s && (id === undefined || s.getItem(LAST_PROJECT_KEY) === id))
			s.removeItem(LAST_PROJECT_KEY)
	} catch {
		// As above.
	}
}

/** The hash to start at: the last project when the app starts without a route, else the
 * hash as it is. An explicit `#/` (the library) is kept. */
export function startHash(hash: string, last: string | null): string {
	if ((hash === '' || hash === '#') && last)
		return routeHref({ screen: 'project', projectId: last })
	return hash
}
