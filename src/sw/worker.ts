// The service worker's work, with the browser passed in so that it runs under unit tests:
// the verified, all-or-nothing install, the cleanup on activation, and answering a request
// (architecture.md section 11). sw.ts wires these to the worker's events.
import { accept, cacheNameOf, requestFor, route, SHELL, staleCaches } from './install'

export interface WorkerEnv {
	buildId: string
	precache: readonly string[]
	/** The registration's scope, an absolute URL ending in '/'. */
	scope: string
	caches: CacheStorage
	fetch: (input: string | Request, init?: RequestInit) => Promise<Response>
	/** The current time, for the install stamp. */
	now?: () => number
}

/** The entry in each build's cache that records when the install finished. No request maps to
 * it: route() serves only listed files. */
const STAMP = '__fjader-installed'

const stampUrl = (scope: string) => new URL(STAMP, scope).href

/** Fetches every file of the build, checks each one, and only when all have passed stores them in
 * the build's cache, followed by the install stamp. Rejects (and leaves no cache behind) when any
 * file fails. */
export async function installBuild(env: WorkerEnv): Promise<void> {
	const { buildId, precache, scope } = env
	const checked = await Promise.all(
		precache.map(async (file) => {
			const request = requestFor(file, buildId)
			const response = await env.fetch(new URL(request.url, scope).href, {
				cache: request.cache,
				credentials: 'same-origin',
			})
			const contentType = response.headers.get('content-type')
			const body = await response.arrayBuffer()
			const text = file === SHELL ? new TextDecoder().decode(body) : undefined
			if (!accept(file, { status: response.status, contentType, body: text }, buildId)) {
				throw new Error(`install ${buildId}: ${file} answered ${response.status} ${contentType}`)
			}
			// A fresh response: no redirect flag, no transfer headers that no longer fit the body.
			const headers = contentType ? { 'Content-Type': contentType } : undefined
			return [file, new Response(body, { status: 200, headers })] as const
		}),
	)
	const name = cacheNameOf(buildId)
	try {
		const cache = await env.caches.open(name)
		for (const [file, response] of checked) await cache.put(new URL(file, scope).href, response)
		await cache.put(stampUrl(scope), new Response(String((env.now ?? Date.now)())))
	} catch (error) {
		await env.caches.delete(name)
		throw error
	}
}

async function stampOf(caches: CacheStorage, name: string, scope: string): Promise<number> {
	const response = await (await caches.open(name)).match(stampUrl(scope))
	return response ? Number(await response.text()) || 0 : 0
}

/** Whether this build's cache holds every file of its list (the browser may have evicted it, or
 * it may have been deleted while this worker waited). */
export async function cacheComplete(env: WorkerEnv): Promise<boolean> {
	const name = cacheNameOf(env.buildId)
	if (!(await env.caches.has(name))) return false
	const cache = await env.caches.open(name)
	for (const file of env.precache) {
		if (!(await cache.match(new URL(file, env.scope).href))) return false
	}
	return true
}

/** Deletes every other build's cache that was installed before this one. A build installed later
 * (one that installs while this one activates) keeps its cache for its own activation. */
export async function removeStaleCaches(
	env: Pick<WorkerEnv, 'buildId' | 'caches' | 'scope'>,
): Promise<void> {
	const own = await stampOf(env.caches, cacheNameOf(env.buildId), env.scope)
	const stale = staleCaches(await env.caches.keys(), env.buildId)
	await Promise.all(
		stale.map(async (name) => {
			if ((await stampOf(env.caches, name, env.scope)) <= own) await env.caches.delete(name)
		}),
	)
}

/** The activation: make sure this build's files are all there (installing them again if not),
 * then delete older builds' caches. Resolves false when the build cannot be served, in which case
 * the worker must not take control. */
export async function activateBuild(env: WorkerEnv): Promise<boolean> {
	if (!(await cacheComplete(env))) {
		try {
			await env.caches.delete(cacheNameOf(env.buildId))
			await installBuild(env)
		} catch {
			return false
		}
	}
	await removeStaleCaches(env)
	return true
}

/** Whether the worker answers a request itself. It leaves to the browser other origins and the
 * navigations it does not answer with the shell. Synchronous, as respondWith() must be called
 * synchronously. */
export function handles(env: Pick<WorkerEnv, 'scope' | 'precache'>, request: Request): boolean {
	if (request.method !== 'GET') return false
	const url = new URL(request.url)
	if (url.origin !== new URL(env.scope).origin) return false
	return request.mode !== 'navigate' || route(url, 'navigate', env.scope, env.precache) === 'shell'
}

/** The response to a request that handles() accepted. Files of the build come from this build's
 * cache only. */
export async function respond(env: WorkerEnv, request: Request): Promise<Response> {
	const url = new URL(request.url)
	const kind = route(url, request.mode, env.scope, env.precache)
	if (kind !== 'network') {
		const cache = await env.caches.open(cacheNameOf(env.buildId))
		const key = new URL(kind === 'shell' ? SHELL : url.pathname, env.scope)
		key.search = ''
		const hit = await cache.match(key.href)
		if (hit) return hit
		// The browser evicted the cache: the network is the only source left.
		if (kind === 'shell') return env.fetch(key.href, { cache: 'no-store' })
	}
	return env.fetch(request, { cache: 'no-store' })
}
