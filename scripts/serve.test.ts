import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { acceptsGzip, buildIdOf, createHandler, headersFor, parseHeaderRules, serve } from './serve'

const HEADERS = `# test rules
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/
  Cache-Control: no-store
/index.html
  Cache-Control: no-store
`

let base: string
let server: ReturnType<typeof serve>
let origin: string

beforeAll(() => {
	// base/package.json sits next to the served directory, as in a checkout.
	base = mkdtempSync(path.join(tmpdir(), 'fjader-serve-'))
	writeFileSync(path.join(base, 'package.json'), '{"name":"secret"}')
	const dist = path.join(base, 'dist')
	mkdirSync(path.join(dist, 'assets'), { recursive: true })
	writeFileSync(
		path.join(dist, 'index.html'),
		'<!doctype html><html><head><meta name="fjader-build" content="abc1234"></head><body><div id="root"></div></body></html>',
	)
	writeFileSync(path.join(dist, 'assets', 'app-1234.js'), 'console.log(1)')
	writeFileSync(
		path.join(dist, 'assets', 'big-1234.js'),
		`${'console.log("fjader");\n'.repeat(500)}`,
	)
	writeFileSync(path.join(dist, 'assets', 'photo.png'), new Uint8Array(2000))
	writeFileSync(path.join(dist, 'assets', 'sqlite3.wasm'), new Uint8Array([0, 97, 115, 109]))
	writeFileSync(path.join(dist, '_headers'), HEADERS)
	symlinkSync(path.join(base, 'package.json'), path.join(dist, 'escape.json'))
	// The storage test harness, built beside dist/.
	mkdirSync(path.join(base, 'dist-harness'))
	writeFileSync(path.join(base, 'dist-harness', 'storage.html'), '<p>harness</p>')
	server = serve(dist, 0)
	origin = `http://localhost:${server.port}`
})

afterAll(() => {
	server.stop(true)
	rmSync(base, { recursive: true, force: true })
})

/** Sends a request line exactly as written, without any client-side path normalisation. */
function rawGet(target: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const socket = connect(Number(server.port), 'localhost')
		let data = ''
		socket.on('data', (chunk) => {
			data += chunk.toString()
		})
		socket.on('end', () => resolve(data))
		socket.on('error', reject)
		socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`)
	})
}

describe('serve.ts', () => {
	test('serves index.html for / with the _headers rules', async () => {
		const res = await fetch(`${origin}/`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toStartWith('text/html')
		expect(res.headers.get('cache-control')).toBe('no-store')
		expect(await res.text()).toContain('id="root"')
	})

	test('applies the rule for hashed assets', async () => {
		const res = await fetch(`${origin}/assets/app-1234.js`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toStartWith('text/javascript')
		expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
	})

	test('answers a missing asset with 404, not the app shell', async () => {
		const res = await fetch(`${origin}/assets/missing.js`)
		expect(res.status).toBe(404)
		expect(res.headers.get('cache-control')).toBe('no-store')
		const body = await res.text()
		expect(body).not.toContain('id="root"')
		expect(body).not.toContain('fjader-build')
	})

	test('sends application/wasm for .wasm', async () => {
		const res = await fetch(`${origin}/assets/sqlite3.wasm`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('application/wasm')
	})

	test('answers /healthz with the build id of the served directory', async () => {
		const res = await fetch(`${origin}/healthz`)
		expect(res.status).toBe(200)
		expect(res.headers.get('cache-control')).toBe('no-store')
		expect(await res.json()).toEqual({ ok: true, buildId: 'abc1234' })
	})

	test('never serves a path outside its directory', async () => {
		for (const target of [
			'/../package.json',
			'/assets/../../package.json',
			'/%2e%2e/package.json',
			'/..%2fpackage.json',
			'/assets/..%2f..%2fpackage.json',
		]) {
			const response = await rawGet(target)
			expect(response.split('\r\n')[0], target).toBe('HTTP/1.1 404 Not Found')
			expect(response, target).not.toContain('secret')
		}
		expect((await fetch(`${origin}/escape.json`)).status).toBe(404)
	})

	test('refuses paths that are not in normal form, so header rules cannot be bypassed', async () => {
		for (const target of ['/index%2ehtml', '//index.html', '/assets/..%2findex.html']) {
			const response = await rawGet(target)
			if (target === '/index%2ehtml') {
				// Decodes to /index.html, and gets that path's rules.
				expect(response.split('\r\n')[0], target).toBe('HTTP/1.1 200 OK')
				expect(response.toLowerCase(), target).toContain('cache-control: no-store')
			} else {
				expect(response.split('\r\n')[0], target).toBe('HTTP/1.1 404 Not Found')
				expect(response, target).not.toContain('id="root"')
				expect(response.toLowerCase(), target).not.toContain('immutable')
			}
		}
	})

	test('sends nosniff on every response', async () => {
		for (const url of ['/', '/assets/missing.js', '/healthz']) {
			expect((await fetch(`${origin}${url}`)).headers.get('x-content-type-options'), url).toBe(
				'nosniff',
			)
		}
	})

	test('does not serve _headers itself', async () => {
		expect((await fetch(`${origin}/_headers`)).status).toBe(404)
	})

	test('rejects methods other than GET and HEAD', async () => {
		expect((await fetch(`${origin}/`, { method: 'POST' })).status).toBe(405)
		const head = await fetch(`${origin}/`, { method: 'HEAD' })
		expect(head.status).toBe(200)
	})
})

describe('compression', () => {
	const big = 'console.log("fjader");\n'.repeat(500)

	test('sends gzip to a client that accepts it, with Vary', async () => {
		const res = await fetch(`${origin}/assets/big-1234.js`, {
			headers: { 'Accept-Encoding': 'gzip, br' },
			decompress: false,
		} as RequestInit)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-encoding')).toBe('gzip')
		expect(res.headers.get('vary')).toBe('Accept-Encoding')
		expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
		const body = new Uint8Array(await res.arrayBuffer())
		expect(body.byteLength).toBeLessThan(big.length)
		expect(new TextDecoder().decode(Bun.gunzipSync(body))).toBe(big)
	})

	test('sends the plain file to a client that does not accept gzip', async () => {
		const res = await fetch(`${origin}/assets/big-1234.js`, {
			headers: { 'Accept-Encoding': 'identity' },
			decompress: false,
		} as RequestInit)
		expect(res.headers.get('content-encoding')).toBeNull()
		expect(res.headers.get('vary')).toBe('Accept-Encoding')
		expect(await res.text()).toBe(big)
	})

	test('HEAD sends the same headers without a body', async () => {
		const res = await fetch(`${origin}/assets/big-1234.js`, {
			method: 'HEAD',
			headers: { 'Accept-Encoding': 'gzip' },
			decompress: false,
		} as RequestInit)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-encoding')).toBe('gzip')
		expect((await res.arrayBuffer()).byteLength).toBe(0)
	})

	test('does not compress images, or files that would not get smaller', async () => {
		const png = await fetch(`${origin}/assets/photo.png`, {
			headers: { 'Accept-Encoding': 'gzip' },
			decompress: false,
		} as RequestInit)
		expect(png.headers.get('content-encoding')).toBeNull()
		expect(png.headers.get('vary')).toBeNull()
		const tiny = await fetch(`${origin}/assets/app-1234.js`, {
			headers: { 'Accept-Encoding': 'gzip' },
			decompress: false,
		} as RequestInit)
		expect(tiny.headers.get('content-encoding')).toBeNull()
		expect(await tiny.text()).toBe('console.log(1)')
	})

	test('compresses again a file that changed after start', async () => {
		const file = path.join(base, 'dist', 'assets', 'later.json')
		const get = async () =>
			Bun.gunzipSync(
				new Uint8Array(
					await (
						await fetch(`${origin}/assets/later.json`, {
							headers: { 'Accept-Encoding': 'gzip' },
							decompress: false,
						} as RequestInit)
					).arrayBuffer(),
				),
			)
		writeFileSync(file, JSON.stringify({ v: 'first'.repeat(100) }))
		expect(new TextDecoder().decode(await get())).toContain('first')
		writeFileSync(file, JSON.stringify({ v: 'second'.repeat(100), more: true }))
		expect(new TextDecoder().decode(await get())).toContain('second')
	})

	test('reads Accept-Encoding with q-values', () => {
		expect(acceptsGzip('gzip')).toBe(true)
		expect(acceptsGzip('deflate, gzip;q=0.5')).toBe(true)
		expect(acceptsGzip('gzip;q=0')).toBe(false)
		expect(acceptsGzip('*')).toBe(true)
		expect(acceptsGzip('*;q=0, gzip')).toBe(true)
		expect(acceptsGzip('br')).toBe(false)
		expect(acceptsGzip(null)).toBe(false)
	})
})

describe('header rules', () => {
	test('splats and placeholders match, other characters are literal', () => {
		const rules = parseHeaderRules('/a/*\n  X-A: 1\n/b/:name.js\n  X-B: 2\n/c.d\n  X-C: 3\n')
		expect(headersFor(rules, '/a/x/y').get('x-a')).toBe('1')
		expect(headersFor(rules, '/b/z.js').get('x-b')).toBe('2')
		expect(headersFor(rules, '/b/z/y.js').get('x-b')).toBeNull()
		expect(headersFor(rules, '/cxd').get('x-c')).toBeNull()
	})

	test('a header line before any path is an error', () => {
		expect(() => parseHeaderRules('  X-A: 1\n')).toThrow()
	})
})

test('buildIdOf reads the meta tag in either attribute order', () => {
	expect(buildIdOf('<meta content="x1" name="fjader-build">')).toBe('x1')
	expect(buildIdOf('<meta name="other" content="x"><meta name="fjader-build" content="y">')).toBe(
		'y',
	)
	expect(buildIdOf('<html></html>')).toBeNull()
})

describe('harness', () => {
	test('serves dist-harness/ under /harness/ when it exists', async () => {
		const res = await fetch(`${origin}/harness/storage.html`)
		expect(res.status).toBe(200)
		expect(await res.text()).toBe('<p>harness</p>')
		expect((await fetch(`${origin}/harness/missing.html`)).status).toBe(404)
		expect((await fetch(`${origin}/storage.html`)).status).toBe(404)
		expect(await rawGet('/harness/../package.json')).toStartWith('HTTP/1.1 404')
		expect(await rawGet('/harness/%2e%2e/dist/index.html')).toStartWith('HTTP/1.1 404')
	})

	test('serves no harness when the directory is missing', async () => {
		const other = mkdtempSync(path.join(tmpdir(), 'fjader-serve-'))
		mkdirSync(path.join(other, 'dist'))
		writeFileSync(path.join(other, 'dist', 'index.html'), '<p>app</p>')
		const handler = createHandler(path.join(other, 'dist'))
		const res = await handler(new Request('http://localhost/harness/storage.html'))
		expect(res.status).toBe(404)
		rmSync(other, { recursive: true, force: true })
	})
})
