// The fragment router: #/ is the library, #/p/<projectId> a project. A fragment route works from
// any path and on any static host.
import { useSyncExternalStore } from 'react'

export type Route = { screen: 'library' } | { screen: 'project'; projectId: string }

export function parseRoute(hash: string): Route {
	const match = /^#\/p\/([^/?#]+)\/?$/.exec(hash)
	if (match?.[1]) {
		try {
			return { screen: 'project', projectId: decodeURIComponent(match[1]) }
		} catch {
			return { screen: 'library' }
		}
	}
	return { screen: 'library' }
}

export function routeHref(route: Route): string {
	return route.screen === 'project' ? `#/p/${encodeURIComponent(route.projectId)}` : '#/'
}

function subscribe(fn: () => void): () => void {
	window.addEventListener('hashchange', fn)
	return () => window.removeEventListener('hashchange', fn)
}

const currentHash = () => location.hash

export function useRoute(): Route {
	const hash = useSyncExternalStore(subscribe, currentHash, () => '')
	return parseRoute(hash)
}
