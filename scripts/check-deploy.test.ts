// check-deploy.ts against scripts/serve.ts, correct and deliberately wrong (spec 17, AC4).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildServiceWorker } from './build-sw'
import { checkDeploy, INITIAL_TRANSFER_BUDGET, parseArgs } from './check-deploy'
import { createHandler } from './serve'

const HEADERS = `/assets/*
  Cache-Control: public, max-age=31536000, immutable
/
  Cache-Control: no-store
/index.html
  Cache-Control: no-store
/sw.js
  Cache-Control: no-cache
/manifest.webmanifest
  Cache-Control: no-cache
`

const shell = (id: string) =>
	`<!doctype html><html><head><meta name="fjader-build" content="${id}">` +
	'<script type="module" crossorigin src="./assets/index-1234.js"></script>' +
	'<link rel="stylesheet" crossorigin href="./assets/index-1234.css">' +
	'</head><body><div id="root"></div></body></html>'

let base: string

/** A build like package 02's: shell, assets, a .wasm file, sw.js, the manifest, _headers and the
 * precache list. `parts` leaves files out. */
function makeDist(
	name: string,
	id: string,
	parts: { headers?: boolean; precache?: string[] | false; wasm?: Uint8Array } = {},
): string {
	const dist = path.join(base, name)
	mkdirSync(path.join(dist, 'assets'), { recursive: true })
	writeFileSync(path.join(dist, 'index.html'), shell(id))
	writeFileSync(path.join(dist, 'assets', 'index-1234.js'), 'console.log("app");\n'.repeat(50))
	writeFileSync(path.join(dist, 'assets', 'index-1234.css'), 'body { margin: 0 }\n')
	writeFileSync(
		path.join(dist, 'assets', 'sqlite3-1234.wasm'),
		parts.wasm ?? new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
	)
	writeFileSync(path.join(dist, 'sw.js'), 'self.addEventListener("fetch", () => {})')
	writeFileSync(path.join(dist, 'manifest.webmanifest'), '{"name":"Fjäder"}')
	if (parts.headers !== false) writeFileSync(path.join(dist, '_headers'), HEADERS)
	const precache = parts.precache ?? [
		'index.html',
		'assets/index-1234.js',
		'assets/index-1234.css',
		'assets/sqlite3-1234.wasm',
		'manifest.webmanifest',
	]
	if (precache !== false) writeFileSync(path.join(dist, 'precache.json'), JSON.stringify(precache))
	return dist
}

type Tamper = (request: Request, response: Response) => Response | Promise<Response>
const servers: ReturnType<typeof Bun.serve>[] = []

/** serve.ts for dist, with an optional change to its responses. Returns the localhost URL. */
function start(dist: string, tamper?: Tamper): string {
	const handler = createHandler(dist)
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const response = await handler(request)
			return tamper ? tamper(request, response) : response
		},
	})
	servers.push(server)
	return `http://localhost:${server.port}/`
}

const withHeaders = (response: Response, change: (headers: Headers) => void) => {
	const headers = new Headers(response.headers)
	change(headers)
	return new Response(response.body, { status: response.status, headers })
}

beforeAll(() => {
	base = mkdtempSync(path.join(tmpdir(), 'fjader-check-deploy-'))
})

afterAll(() => {
	for (const server of servers) server.stop(true)
	rmSync(base, { recursive: true, force: true })
})

describe('check-deploy.ts', () => {
	test('passes for a correct build served by serve.ts', async () => {
		const dist = makeDist('good', 'abc1234')
		const result = await checkDeploy({ url: start(dist), dist, buildId: 'abc1234' })
		expect(result.failures).toEqual([])
		expect(result.lines.filter((line) => line.startsWith('skip'))).toEqual([])
		expect(result.lines.join('\n')).toContain('all 5 precached files answer 200')
	})

	test("with package 02's public/ files and build-sw.ts, runs every check and passes", async () => {
		const dist = path.join(base, 'package-02')
		mkdirSync(path.join(dist, 'assets'), { recursive: true })
		cpSync(path.join(import.meta.dir, '..', 'public'), dist, { recursive: true })
		writeFileSync(path.join(dist, 'index.html'), shell('abc1234'))
		writeFileSync(path.join(dist, 'assets', 'index-1234.js'), 'console.log("app")')
		writeFileSync(path.join(dist, 'assets', 'index-1234.css'), 'body { margin: 0 }')
		writeFileSync(path.join(dist, 'assets', 'sqlite3-1234.wasm'), new Uint8Array([0, 97, 115, 109]))
		const { precache } = await buildServiceWorker(dist)
		const result = await checkDeploy({ url: start(dist), dist })
		expect(result.failures).toEqual([])
		expect(result.lines.filter((line) => line.startsWith('skip'))).toEqual([])
		expect(result.lines).toContain(`ok    all ${precache.length} precached files answer 200`)
		for (const pathname of ['/sw.js', '/manifest.webmanifest', '/index.html']) {
			expect(result.lines.some((line) => line.startsWith(`ok    ${pathname} has`))).toBe(true)
		}
	})

	test('takes the expected build id from the build when none is given', async () => {
		const dist = makeDist('implicit', 'def5678')
		const result = await checkDeploy({ url: start(dist), dist })
		expect(result.failures).toEqual([])
	})

	test('without _headers, the precache list and .wasm (before package 02), skips those checks', async () => {
		const dist = path.join(base, 'bare')
		mkdirSync(path.join(dist, 'assets'), { recursive: true })
		writeFileSync(path.join(dist, 'index.html'), shell('aaa1111'))
		writeFileSync(path.join(dist, 'assets', 'index-1234.js'), 'console.log(1)')
		writeFileSync(path.join(dist, 'assets', 'index-1234.css'), 'body{}')
		const result = await checkDeploy({ url: start(dist), dist, buildId: 'aaa1111' })
		expect(result.failures).toEqual([])
		const skipped = result.lines.filter((line) => line.startsWith('skip')).join('\n')
		expect(skipped).toContain('precache list')
		expect(skipped).toContain('application/wasm')
		expect(skipped).toContain('no _headers rule')
		// The 404 header comes from serve.ts itself and is always checked.
		expect(result.lines).toContain('ok    404 has Cache-Control: no-store')
	})

	test('fails when the server answers a missing file with the app shell', async () => {
		const dist = makeDist('shell-fallback', 'abc1234')
		const url = start(dist, async (request, response) => {
			if (response.status !== 404) return response
			return createHandler(dist)(new Request(new URL('/', request.url)))
		})
		const result = await checkDeploy({ url, dist, buildId: 'abc1234' })
		expect(result.failures.join('\n')).toContain('missing file: status 200')
	})

	test('fails when the 404 body is the shell even with status 404', async () => {
		const dist = makeDist('shell-404', 'abc1234')
		const url = start(dist, (_request, response) =>
			response.status === 404
				? new Response(shell('abc1234'), { status: 404, headers: response.headers })
				: response,
		)
		const result = await checkDeploy({ url, dist, buildId: 'abc1234' })
		expect(result.failures.join('\n')).toContain('the 404 body is the app shell')
	})

	test('fails when .wasm has the wrong MIME type', async () => {
		const dist = makeDist('wasm-mime', 'abc1234')
		const url = start(dist, (request, response) =>
			request.url.endsWith('.wasm')
				? withHeaders(response, (h) => h.set('Content-Type', 'application/octet-stream'))
				: response,
		)
		const result = await checkDeploy({ url, dist, buildId: 'abc1234' })
		expect(result.failures.join('\n')).toContain('expected application/wasm')
	})

	test('fails when index.html is stale', async () => {
		const served = makeDist('stale-served', 'old1234')
		const expected = makeDist('stale-expected', 'new5678')
		const result = await checkDeploy({ url: start(served), dist: expected, buildId: 'new5678' })
		const failures = result.failures.join('\n')
		expect(failures).toContain('index.html has build id old1234, expected new5678')
		expect(failures).toContain('/healthz')
	})

	test('fails when a header of the table is missing', async () => {
		const dist = makeDist('missing-header', 'abc1234')
		const url = start(dist, (request, response) =>
			new URL(request.url).pathname === '/sw.js'
				? withHeaders(response, (h) => h.delete('Cache-Control'))
				: response,
		)
		const result = await checkDeploy({ url, dist, buildId: 'abc1234' })
		expect(result.failures).toEqual(['/sw.js: Cache-Control "", expected no-cache'])
	})

	test('fails when the 404 lacks no-store', async () => {
		const dist = makeDist('cached-404', 'abc1234')
		const url = start(dist, (_request, response) =>
			response.status === 404
				? withHeaders(response, (h) => h.set('Cache-Control', 'max-age=600'))
				: response,
		)
		const result = await checkDeploy({ url, dist, buildId: 'abc1234' })
		expect(result.failures.join('\n')).toContain('404: Cache-Control "max-age=600"')
	})

	test('fails when a response carries COOP or COEP', async () => {
		const dist = makeDist('coop', 'abc1234')
		const url = start(dist, (request, response) =>
			new URL(request.url).pathname === '/'
				? withHeaders(response, (h) => h.set('Cross-Origin-Opener-Policy', 'same-origin'))
				: response,
		)
		const result = await checkDeploy({ url, dist, buildId: 'abc1234' })
		expect(result.failures.join('\n')).toContain('COOP/COEP headers on /')
	})

	test('fails when a precached file is missing on the server', async () => {
		const dist = makeDist('precache-missing', 'abc1234', {
			precache: ['index.html', 'assets/gone-1234.js'],
		})
		const result = await checkDeploy({ url: start(dist), dist, buildId: 'abc1234' })
		expect(result.failures).toEqual(['precache list: assets/gone-1234.js (404)'])
	})

	test('fails, not crashes, when precache.json is malformed', async () => {
		const dist = makeDist('precache-bad', 'abc1234')
		for (const content of ['{not json', '{"a":1}', '[1, 2]']) {
			writeFileSync(path.join(dist, 'precache.json'), content)
			const result = await checkDeploy({ url: start(dist), dist, buildId: 'abc1234' })
			expect(result.failures).toEqual(['precache.json is not a list of URLs'])
		}
	})

	test('fails when the initial files exceed the transfer budget', async () => {
		// Random bytes do not compress (getRandomValues fills at most 64 KiB at a time).
		const big = new Uint8Array(INITIAL_TRANSFER_BUDGET + 1)
		for (let i = 0; i < big.length; i += 65_536) {
			big.set(crypto.getRandomValues(new Uint8Array(Math.min(65_536, big.length - i))), i)
		}
		const dist = makeDist('too-big', 'abc1234', { wasm: big })
		const result = await checkDeploy({ url: start(dist), dist, buildId: 'abc1234' })
		expect(result.failures.join('\n')).toContain('exceeds the budget')
	})

	test('measures the initial files compressed', async () => {
		const dist = makeDist('compressed', 'abc1234')
		const result = await checkDeploy({ url: start(dist), dist, buildId: 'abc1234' })
		const info = result.lines.find((line) => line.startsWith('info')) ?? ''
		// index-1234.js is 1,000 bytes uncompressed and far smaller gzipped.
		const js = Number(info.match(/assets\/index-1234\.js (\d+)/)?.[1])
		expect(js).toBeGreaterThan(0)
		expect(js).toBeLessThan(200)
	})

	test('refuses plain HTTP for any host but localhost, before fetching anything', async () => {
		const dist = makeDist('http', 'abc1234')
		for (const url of ['http://example.invalid/', 'http://10.0.0.1:8080/']) {
			const result = await checkDeploy({ url, dist, buildId: 'abc1234' })
			expect(result.failures).toHaveLength(1)
			expect(result.failures[0]).toContain('is not HTTPS')
		}
	})

	test('fails when the build directory has no index.html', async () => {
		const result = await checkDeploy({
			url: 'http://localhost:1/',
			dist: path.join(base, 'nothing'),
		})
		expect(result.failures[0]).toContain('index.html is missing')
	})
})

describe('command line', () => {
	test('reads the URL and options', () => {
		expect(parseArgs(['https://a.example'])).toEqual({
			url: 'https://a.example',
			dist: 'dist',
			buildId: undefined,
		})
		expect(parseArgs(['--build-id', 'abc1234', '--dist', 'out', 'https://a.example'])).toEqual({
			url: 'https://a.example',
			dist: 'out',
			buildId: 'abc1234',
		})
	})

	test('refuses an option without a value, an unknown option, and a missing URL', () => {
		for (const args of [
			['https://a.example', '--build-id'],
			['--dist', '--build-id', 'x', 'https://a.example'],
			['--dist=out', 'https://a.example'],
			['https://a.example', 'https://b.example'],
			[],
		]) {
			expect(typeof parseArgs(args), args.join(' ')).toBe('string')
		}
	})
})
