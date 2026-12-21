import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildServiceWorker, precacheList } from './build-sw'

let dist: string

beforeAll(() => {
	dist = mkdtempSync(path.join(tmpdir(), 'fjader-build-sw-'))
	mkdirSync(path.join(dist, 'assets'))
	const files: Record<string, string> = {
		'index.html': '<!doctype html><meta name="fjader-build" content="abc1234">',
		'assets/index-1a2b.js': 'console.log(1)',
		'assets/index-1a2b.js.map': '{}',
		'assets/index-3c4d.css': 'body{}',
		'assets/lazy chunk-5e6f.js': 'export {}',
		'manifest.webmanifest': '{}',
		'icon-192.png': 'png',
		'404.html': '<p>Not found</p>',
		_headers: '/sw.js\n  Cache-Control: no-cache\n',
		'sw.js': 'old',
		'precache.json': '[]',
	}
	for (const [file, content] of Object.entries(files)) {
		writeFileSync(path.join(dist, file), content)
	}
})

afterAll(() => rmSync(dist, { recursive: true, force: true }))

describe('precacheList', () => {
	test('lists the app files, index.html first, as encoded relative URLs', () => {
		expect(precacheList(dist)).toEqual([
			'index.html',
			'assets/index-1a2b.js',
			'assets/index-3c4d.css',
			'assets/lazy%20chunk-5e6f.js',
			'icon-192.png',
			'manifest.webmanifest',
		])
	})

	test('refuses a directory without index.html', () => {
		const empty = mkdtempSync(path.join(tmpdir(), 'fjader-build-sw-empty-'))
		expect(() => precacheList(empty)).toThrow('no index.html')
		rmSync(empty, { recursive: true })
	})
})

describe('buildServiceWorker', () => {
	test('writes sw.js with the build id and the list, and precache.json', async () => {
		const result = await buildServiceWorker(dist)
		expect(result.buildId).toBe('abc1234')
		const list = JSON.parse(readFileSync(path.join(dist, 'precache.json'), 'utf8'))
		expect(list).toEqual(result.precache)
		expect(list[0]).toBe('index.html')
		const sw = readFileSync(path.join(dist, 'sw.js'), 'utf8')
		expect(sw).toContain('"abc1234"')
		expect(sw).toContain('"assets/index-3c4d.css"')
		expect(sw).not.toContain('__BUILD_ID__')
		expect(sw).not.toContain('__PRECACHE__')
		// One classic script: no module syntax left.
		expect(sw).not.toMatch(/^\s*(import|export)\b/m)
		// The list does not change by building again (sw.js and precache.json are not in it).
		expect((await buildServiceWorker(dist)).precache).toEqual(result.precache)
		expect(result.bytes).toBeGreaterThan(0)
	})

	test('the bundled worker installs, serves and answers messages', async () => {
		await buildServiceWorker(dist)
		const source = readFileSync(path.join(dist, 'sw.js'), 'utf8')
		// A minimal service worker scope to run the bundle in.
		const handlers = new Map<string, (event: unknown) => void>()
		let skipped = false
		const scope = {
			registration: { scope: 'https://example.test/' },
			caches: undefined,
			clients: { claim: async () => {} },
			fetch: async () => new Response('x'),
			skipWaiting: async () => {
				skipped = true
			},
			addEventListener: (type: string, fn: (event: unknown) => void) => handlers.set(type, fn),
		}
		new Function('self', 'fetch', source)(scope, scope.fetch)
		expect([...handlers.keys()].sort()).toEqual(['activate', 'fetch', 'install', 'message'])
		const replies: unknown[] = []
		handlers.get('message')?.({
			data: { type: 'build-id' },
			ports: [{ postMessage: (m: unknown) => replies.push(m) }],
			waitUntil: () => {},
		})
		expect(replies).toEqual([{ type: 'build-id', buildId: 'abc1234' }])
		handlers.get('message')?.({ data: { type: 'activate' }, ports: [], waitUntil: () => {} })
		expect(skipped).toBe(true)
	})
})
