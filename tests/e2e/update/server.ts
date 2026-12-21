// The test server of docs/specs/02-pwa-updates.md: serves build A or build B with
// scripts/serve.ts, switches between them, and misbehaves for one path when told to.
//
//   bun tests/e2e/update/server.ts <dist-a> <dist-b>
//
// Listens on a free port and prints "port <n>". Control, under /__test/:
//   POST /__test/build?to=a|b
//   POST /__test/switch-on-sw          switch to B when sw.js is first requested
//   POST /__test/fault?path=/x&kind=404|shell|index-a   (DELETE /__test/fault clears all)
//   GET  /__test/requests               {"paths": [...]} of every request since the last reset
//   POST /__test/requests/reset
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createHandler } from '../../../scripts/serve'

type Fault = '404' | 'shell' | 'index-a'

const [distA, distB] = process.argv.slice(2)
if (!distA || !distB) {
	console.error('usage: bun tests/e2e/update/server.ts <dist-a> <dist-b>')
	process.exit(2)
}

const builds = { a: createHandler(distA), b: createHandler(distB) }
const shells = {
	a: readFileSync(path.join(distA, 'index.html'), 'utf8'),
	b: readFileSync(path.join(distB, 'index.html'), 'utf8'),
}
let current: 'a' | 'b' = 'a'
let switchOnSw = false
const faults = new Map<string, Fault>()
let requests: string[] = []

const html = (body: string, status = 200) =>
	new Response(body, {
		status,
		headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
	})

function control(url: URL, method: string): Response {
	const route = url.pathname.slice('/__test/'.length)
	if (route === 'build' && method === 'POST') {
		const to = url.searchParams.get('to')
		if (to !== 'a' && to !== 'b') return new Response('to=a|b', { status: 400 })
		current = to
	} else if (route === 'switch-on-sw' && method === 'POST') {
		switchOnSw = true
	} else if (route === 'fault' && method === 'POST') {
		const at = url.searchParams.get('path')
		const kind = url.searchParams.get('kind')
		if (!at || (kind !== '404' && kind !== 'shell' && kind !== 'index-a')) {
			return new Response('path=/x&kind=404|shell|index-a', { status: 400 })
		}
		faults.set(at, kind)
	} else if (route === 'fault' && method === 'DELETE') {
		faults.clear()
	} else if (route === 'requests' && method === 'GET') {
		return Response.json({ paths: requests, build: current })
	} else if (route === 'requests/reset' && method === 'POST') {
		requests = []
	} else {
		return new Response('unknown control', { status: 404 })
	}
	return Response.json({ ok: true, build: current })
}

const server = Bun.serve({
	port: 0,
	development: false,
	async fetch(request) {
		const url = new URL(request.url)
		if (url.pathname.startsWith('/__test/')) return control(url, request.method)
		requests.push(url.pathname + url.search)
		if (url.pathname === '/sw.js' && switchOnSw) {
			switchOnSw = false
			current = 'b'
		}
		const fault = faults.get(url.pathname)
		if (fault === '404') return html('<p>Not found</p>', 404)
		if (fault === 'shell') return html(shells[current])
		if (fault === 'index-a') return html(shells.a)
		return builds[current](request)
	},
})

console.log(`port ${server.port}`)
