import { describe, expect, test } from 'bun:test'
import { installBuild, removeStaleCaches, respond, type WorkerEnv } from './worker'

const SCOPE = 'https://example.test/'
const ID = 'bbb2222'
const PRECACHE = ['index.html', 'assets/index-b.js', 'assets/index.css', 'icon-192.png']
const shell = (id: string) => `<!doctype html><meta name="fjader-build" content="${id}"><p>app</p>`

/** A Cache Storage in memory, with the calls it received. */
function fakeCaches(): CacheStorage & { store: Map<string, Map<string, Response>> } {
	const store = new Map<string, Map<string, Response>>()
	const cacheOf = (entries: Map<string, Response>) =>
		({
			async put(key: string, response: Response) {
				entries.set(key, response)
			},
			async match(key: string) {
				return entries.get(key)?.clone()
			},
		}) as unknown as Cache
	return {
		store,
		async open(name: string) {
			let entries = store.get(name)
			if (!entries) {
				entries = new Map()
				store.set(name, entries)
			}
			return cacheOf(entries)
		},
		async keys() {
			return [...store.keys()]
		},
		async delete(name: string) {
			return store.delete(name)
		},
		async has(name: string) {
			return store.has(name)
		},
		async match() {
			return undefined
		},
	} as unknown as CacheStorage & { store: Map<string, Map<string, Response>> }
}

type Server = (path: string, init?: RequestInit) => Response
const good: Server = (path) => {
	if (path.startsWith('/index.html')) {
		return new Response(shell(ID), { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
	}
	if (path.endsWith('.js'))
		return new Response('js', { headers: { 'Content-Type': 'text/javascript' } })
	if (path.endsWith('.css')) return new Response('css', { headers: { 'Content-Type': 'text/css' } })
	if (path.endsWith('.png'))
		return new Response('png', { headers: { 'Content-Type': 'image/png' } })
	return new Response('Not found', { status: 404 })
}

function envFor(server: Server, caches = fakeCaches()) {
	const requests: { url: string; cache?: RequestCache }[] = []
	const env: WorkerEnv = {
		buildId: ID,
		precache: PRECACHE,
		scope: SCOPE,
		caches,
		fetch: async (input, init) => {
			const url = typeof input === 'string' ? input : input.url
			requests.push({ url, cache: init?.cache })
			const parsed = new URL(url)
			return server(parsed.pathname + parsed.search, init)
		},
	}
	return { env, caches, requests }
}

describe('installBuild', () => {
	test('stores every file under its plain URL in the build cache', async () => {
		const { env, caches, requests } = envFor(good)
		await installBuild(env)
		expect([...caches.store.keys()]).toEqual([`fjader-${ID}`])
		const entries = caches.store.get(`fjader-${ID}`)
		expect([...(entries?.keys() ?? [])].sort()).toEqual(
			PRECACHE.map((file) => `${SCOPE}${file}`).sort(),
		)
		expect(await entries?.get(`${SCOPE}index.html`)?.text()).toBe(shell(ID))
		// Past the HTTP cache, and index.html with the build id in the query.
		expect(requests.every((r) => r.cache === 'no-cache')).toBe(true)
		expect(requests.map((r) => r.url)).toContain(`${SCOPE}index.html?fjader-build=${ID}`)
	})

	test('fails and stores nothing when one file is a 404', async () => {
		const { env, caches } = envFor((path, init) =>
			path === '/assets/index.css' ? new Response('no', { status: 404 }) : good(path, init),
		)
		await expect(installBuild(env)).rejects.toThrow('assets/index.css answered 404')
		expect(caches.store.size).toBe(0)
	})

	test("fails when index.html is another build's", async () => {
		const { env, caches } = envFor((path, init) =>
			path.startsWith('/index.html')
				? new Response(shell('aaa1111'), { headers: { 'Content-Type': 'text/html' } })
				: good(path, init),
		)
		await expect(installBuild(env)).rejects.toThrow('index.html')
		expect(caches.store.size).toBe(0)
	})

	test('fails when a missing asset is answered with the app shell and status 200', async () => {
		const { env, caches } = envFor((path, init) =>
			path === '/assets/index-b.js'
				? new Response(shell(ID), { headers: { 'Content-Type': 'text/html' } })
				: good(path, init),
		)
		await expect(installBuild(env)).rejects.toThrow('assets/index-b.js')
		expect(caches.store.size).toBe(0)
	})

	test('fails when the network fails', async () => {
		const { env, caches } = envFor(good)
		env.fetch = async () => {
			throw new TypeError('Failed to fetch')
		}
		await expect(installBuild(env)).rejects.toThrow('Failed to fetch')
		expect(caches.store.size).toBe(0)
	})

	test('removes a half-written cache when storing fails', async () => {
		const caches = fakeCaches()
		const open = caches.open.bind(caches)
		caches.open = async (name: string) => {
			const cache = await open(name)
			let puts = 0
			const put = cache.put.bind(cache)
			cache.put = async (key, response) => {
				if (++puts === 3) throw new DOMException('quota', 'QuotaExceededError')
				return put(key, response)
			}
			return cache
		}
		const { env } = envFor(good, caches)
		await expect(installBuild(env)).rejects.toThrow('quota')
		expect(caches.store.size).toBe(0)
	})
})

describe('removeStaleCaches', () => {
	test('leaves only the own cache and caches that are not Fjäder caches', async () => {
		const caches = fakeCaches()
		for (const name of [`fjader-${ID}`, 'fjader-aaa1111', 'fjader-ccc3333', 'someone-else']) {
			await caches.open(name)
		}
		await removeStaleCaches({ buildId: ID, caches })
		expect([...caches.store.keys()].sort()).toEqual([`fjader-${ID}`, 'someone-else'])
	})
})

describe('respond', () => {
	async function installed() {
		const setup = envFor(good)
		await installBuild(setup.env)
		setup.requests.length = 0
		return setup
	}
	const get = (path: string, mode: RequestMode = 'cors') => {
		const request = new Request(new URL(path, SCOPE))
		Object.defineProperty(request, 'mode', { value: mode })
		return request
	}

	test('a navigation gets the cached shell without a network request', async () => {
		const { env, requests } = await installed()
		const response = await respond(env, get('./#/p/x', 'navigate'))
		expect(await response?.text()).toBe(shell(ID))
		expect(requests).toEqual([])
	})

	test('a precached file comes from the cache, ignoring its query', async () => {
		const { env, requests } = await installed()
		expect(await (await respond(env, get('./assets/index-b.js?v=1')))?.text()).toBe('js')
		expect(requests).toEqual([])
	})

	test('an unlisted same-origin file goes to the network uncached', async () => {
		const { env, requests } = await installed()
		const response = await respond(env, get('./healthz'))
		expect(response?.status).toBe(404)
		expect(requests).toEqual([{ url: `${SCOPE}healthz`, cache: 'no-store' }])
	})

	test("another origin's request is left to the browser", async () => {
		const { env, requests } = await installed()
		expect(await respond(env, new Request('https://other.test/x.js'))).toBeNull()
		expect(requests).toEqual([])
	})

	test("never serves another build's cache", async () => {
		const { env, caches } = await installed()
		const other = await caches.open('fjader-aaa1111')
		await other.put(`${SCOPE}assets/index-a.js`, new Response('old'))
		const response = await respond(env, get('./assets/index-a.js'))
		// Not in this build's list: the network answers, never the other cache.
		expect(await response?.text()).not.toBe('old')
	})
})
