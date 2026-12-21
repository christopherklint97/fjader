import { describe, expect, test } from 'bun:test'
import {
	accept,
	BUILD_QUERY,
	buildIdInHtml,
	cacheNameOf,
	requestFor,
	route,
	staleCaches,
} from './install'

const ID = 'abc1234'
const shell = (id: string) =>
	`<!doctype html><html><head><meta charset="utf-8"><meta name="fjader-build" content="${id}"></head></html>`
const HTML = 'text/html; charset=utf-8'
const JS = 'text/javascript; charset=utf-8'

describe('cacheNameOf and requestFor', () => {
	test('the cache is named after the build', () => {
		expect(cacheNameOf(ID)).toBe('fjader-abc1234')
	})

	test('index.html is fetched with the build id in the query, past the HTTP cache', () => {
		expect(requestFor('index.html', ID)).toEqual({
			url: `index.html?${BUILD_QUERY}=abc1234`,
			cache: 'no-cache',
		})
	})

	test('other files are fetched as named, past the HTTP cache', () => {
		expect(requestFor('assets/index-1a2b.js', ID)).toEqual({
			url: 'assets/index-1a2b.js',
			cache: 'no-cache',
		})
	})
})

describe('accept', () => {
	test('accepts an asset with status 200 and its own type', () => {
		expect(accept('assets/index-1a2b.js', { status: 200, contentType: JS }, ID)).toBe(true)
		expect(accept('icon-192.png', { status: 200, contentType: 'image/png' }, ID)).toBe(true)
		expect(accept('assets/x.wasm', { status: 200, contentType: null }, ID)).toBe(true)
	})

	test('rejects any status other than 200', () => {
		for (const status of [404, 500, 304, 206, 301, 0]) {
			expect(accept('assets/index-1a2b.js', { status, contentType: JS }, ID)).toBe(false)
		}
		expect(accept('index.html', { status: 404, contentType: HTML, body: shell(ID) }, ID)).toBe(
			false,
		)
	})

	test('rejects an HTML response for a .js URL (a host answering with the app shell)', () => {
		expect(
			accept('assets/index-1a2b.js', { status: 200, contentType: HTML, body: shell(ID) }, ID),
		).toBe(false)
		expect(accept('assets/style.css', { status: 200, contentType: 'TEXT/HTML' }, ID)).toBe(false)
		expect(accept('manifest.webmanifest', { status: 200, contentType: 'text/html' }, ID)).toBe(
			false,
		)
	})

	test('accepts index.html that names this build', () => {
		expect(accept('index.html', { status: 200, contentType: HTML, body: shell(ID) }, ID)).toBe(true)
	})

	test('rejects index.html without the build id', () => {
		const bare = '<!doctype html><html><head><title>Fjäder</title></head></html>'
		expect(accept('index.html', { status: 200, contentType: HTML, body: bare }, ID)).toBe(false)
	})

	test('rejects index.html of another build, and without a body', () => {
		expect(
			accept('index.html', { status: 200, contentType: HTML, body: shell('def5678') }, ID),
		).toBe(false)
		expect(accept('index.html', { status: 200, contentType: HTML }, ID)).toBe(false)
	})

	test('rejects index.html that is not HTML', () => {
		expect(accept('index.html', { status: 200, contentType: JS, body: shell(ID) }, ID)).toBe(false)
		expect(accept('index.html', { status: 200, contentType: null, body: shell(ID) }, ID)).toBe(
			false,
		)
	})
})

describe('buildIdInHtml', () => {
	test('reads the meta tag in either attribute order', () => {
		expect(buildIdInHtml(shell(ID))).toBe(ID)
		expect(buildIdInHtml(`<meta content='${ID}' name='fjader-build' />`)).toBe(ID)
		expect(buildIdInHtml('<meta name="theme-color" content="#fff">')).toBeNull()
	})
})

describe('staleCaches', () => {
	test('lists every other fjader- cache and nothing else', () => {
		expect(
			staleCaches(
				['fjader-abc1234', 'fjader-def5678', 'fjader-0000000-20261221T200000Z', 'other', 'fjade'],
				ID,
			),
		).toEqual(['fjader-def5678', 'fjader-0000000-20261221T200000Z'])
	})

	test('is empty when only the own cache exists', () => {
		expect(staleCaches(['fjader-abc1234'], ID)).toEqual([])
		expect(staleCaches([], ID)).toEqual([])
	})
})

describe('route', () => {
	const scope = 'https://example.test/app/'
	const precache = ['index.html', 'assets/index-1a2b.js', 'manifest.webmanifest']
	const at = (path: string) => new URL(path, scope)

	test('a navigation to the scope root or index.html gets the shell', () => {
		expect(route(at('./'), 'navigate', scope, precache)).toBe('shell')
		expect(route(at('./?x=1#/p/a'), 'navigate', scope, precache)).toBe('shell')
		expect(route(at('./index.html?x=1#/p/a'), 'navigate', scope, precache)).toBe('shell')
	})

	test('a navigation to any other path goes to the network, where relative URLs resolve', () => {
		expect(route(at('./somewhere/else'), 'navigate', scope, precache)).toBe('network')
		expect(route(at('./x/y'), 'navigate', scope, precache)).toBe('network')
		expect(route(at('./assets/index-1a2b.js'), 'navigate', scope, precache)).toBe('network')
	})

	test('a listed file comes from the cache, whatever its query', () => {
		expect(route(at('./assets/index-1a2b.js'), 'cors', scope, precache)).toBe('precached')
		expect(route(at('./manifest.webmanifest?v=2'), 'no-cors', scope, precache)).toBe('precached')
	})

	test('an unlisted same-origin file goes to the network', () => {
		expect(route(at('./assets/other-9z.js'), 'cors', scope, precache)).toBe('network')
		expect(route(at('./healthz'), 'cors', scope, precache)).toBe('network')
		expect(route(at('./'), 'cors', scope, precache)).toBe('network')
	})

	test('another origin, or a path outside the scope, is never served from the cache', () => {
		expect(route(new URL('https://cdn.test/app/index.html'), 'navigate', scope, precache)).toBe(
			'network',
		)
		expect(
			route(new URL('https://cdn.test/app/assets/index-1a2b.js'), 'cors', scope, precache),
		).toBe('network')
		expect(route(new URL('https://example.test/other/'), 'navigate', scope, precache)).toBe(
			'network',
		)
	})
})
