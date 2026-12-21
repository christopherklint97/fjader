// The service worker's decisions as pure functions (architecture.md section 11): which cache a
// build owns, how each file is fetched at install, which responses are accepted, which caches are
// stale, and how a request is answered. sw.ts and worker.ts do the I/O.

const CACHE_PREFIX = 'fjader-'

/** The query parameter that carries the build id when index.html is fetched at install, so that a
 * CDN cannot answer with a copy from an earlier build. */
export const BUILD_QUERY = 'fjader-build'

/** The one file whose content is checked for the build id; it is always first in the list. */
export const SHELL = 'index.html'

export function cacheNameOf(buildId: string): string {
	return `${CACHE_PREFIX}${buildId}`
}

/** How the install fetches one file of the list: always past the browser's HTTP cache, and
 * index.html with the build id in the query string. */
export function requestFor(url: string, buildId: string): { url: string; cache: RequestCache } {
	if (url === SHELL) {
		return { url: `${SHELL}?${BUILD_QUERY}=${encodeURIComponent(buildId)}`, cache: 'no-cache' }
	}
	return { url, cache: 'no-cache' }
}

function isHtml(contentType: string | null): boolean {
	return contentType !== null && /^\s*text\/html\b/i.test(contentType)
}

/** The build id in `<meta name="fjader-build" content="…">`, or null. */
export function buildIdInHtml(html: string): string | null {
	for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
		if (!/\bname\s*=\s*["']fjader-build["']/i.test(tag)) continue
		return tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1] ?? null
	}
	return null
}

/** Whether a fetched file may go into the build's cache: status 200; index.html must be HTML that
 * names this build; any other file must not be HTML unless its name says so (a host that answers
 * unknown paths with the app shell). */
export function accept(
	url: string,
	res: { status: number; contentType: string | null; body?: string },
	buildId: string,
): boolean {
	if (res.status !== 200) return false
	if (url === SHELL) {
		return isHtml(res.contentType) && res.body !== undefined && buildIdInHtml(res.body) === buildId
	}
	if (isHtml(res.contentType)) return /\.html?$/i.test(url.split(/[?#]/)[0] ?? '')
	return true
}

/** The caches an activated worker deletes: every Fjäder cache except its own. */
export function staleCaches(names: string[], buildId: string): string[] {
	const own = cacheNameOf(buildId)
	return names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== own)
}

/** How the worker answers a request. 'shell': index.html from its own cache (a navigation to the
 * scope root or to index.html); 'precached': the file from its own cache; 'network': passed to
 * the network (same origin) or not handled at all (another origin, or a navigation to any other
 * path, where the build's relative URLs would not resolve). */
export function route(
	url: URL,
	mode: RequestMode,
	scope: string,
	precache: readonly string[],
): 'shell' | 'precached' | 'network' {
	const base = new URL(scope)
	if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return 'network'
	const relative = url.pathname.slice(base.pathname.length)
	if (mode === 'navigate') return relative === '' || relative === SHELL ? 'shell' : 'network'
	return relative !== '' && precache.includes(relative) ? 'precached' : 'network'
}
