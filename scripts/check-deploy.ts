// Checks a running site against the build it should serve (docs/specs/17-deploy.md). The deploy
// script runs it from inside the container image after each deploy, with the image's own dist/.
//
//   bun scripts/check-deploy.ts [--dist <dir>] [--build-id <id>] <url>
//
// --dist is the build the site should serve (default: dist); --build-id is the build id it should
// report (default: the one in <dist>/index.html). Exits 1 when any check fails.
//
// Checks that depend on files package 02 adds run only when the build has them: the precache list
// (<dist>/precache.json), the header rules (<dist>/_headers; a path is checked only when a rule
// covers it), sw.js and the .wasm files. Each skipped check is printed as "skip".
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { buildIdOf, type HeaderRule, headersFor, parseHeaderRules } from './serve'

/** The cold-open transfer budget of docs/specs/17-deploy.md: the initial files, compressed. */
export const INITIAL_TRANSFER_BUDGET = 1_200_000

/** Hosts that may be checked over plain HTTP, for local runs. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

export interface CheckOptions {
	url: string
	dist: string
	buildId?: string
}

export interface CheckResult {
	failures: string[]
	lines: string[]
}

interface Fetched {
	status: number
	headers: Headers
	body: Uint8Array
}

/** Every file under dir, as URL paths relative to it ("assets/app.js"). */
function listFiles(dir: string): string[] {
	if (!existsSync(dir)) return []
	return readdirSync(dir, { recursive: true, encoding: 'utf8' })
		.filter((file) => statSync(path.join(dir, file)).isFile())
		.map((file) => file.split(path.sep).join('/'))
		.sort()
}

/** The script and stylesheet URLs index.html loads at start. */
function initialFilesOf(html: string): string[] {
	const urls: string[] = []
	for (const tag of html.match(/<(script|link)\b[^>]*>/gi) ?? []) {
		if (/^<script/i.test(tag)) {
			const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1]
			if (src) urls.push(src)
		} else if (/\brel\s*=\s*["'](stylesheet|modulepreload)["']/i.test(tag)) {
			const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1]
			if (href) urls.push(href)
		}
	}
	return urls
}

export async function checkDeploy({ url, dist, buildId }: CheckOptions): Promise<CheckResult> {
	const failures: string[] = []
	const lines: string[] = []
	const ok = (what: string) => lines.push(`ok    ${what}`)
	const skip = (what: string) => lines.push(`skip  ${what}`)
	const fail = (what: string) => {
		failures.push(what)
		lines.push(`FAIL  ${what}`)
	}

	// 7. HTTPS with a valid certificate (fetch verifies it; there is no option to skip that), or a
	// localhost URL over plain HTTP.
	let base: URL
	try {
		base = new URL(url.endsWith('/') ? url : `${url}/`)
	} catch {
		fail(`not a URL: ${url}`)
		return { failures, lines }
	}
	if (
		base.protocol !== 'https:' &&
		!(base.protocol === 'http:' && LOCAL_HOSTS.has(base.hostname))
	) {
		fail(`${base.origin} is not HTTPS (plain HTTP is accepted only for localhost)`)
		return { failures, lines }
	}

	const localIndex = path.join(dist, 'index.html')
	if (!existsSync(localIndex)) {
		fail(`no build at ${dist} (index.html is missing)`)
		return { failures, lines }
	}
	const expected = buildId ?? buildIdOf(readFileSync(localIndex, 'utf8'))
	if (!expected) {
		fail(`no build id given and none in ${localIndex}`)
		return { failures, lines }
	}
	const files = listFiles(dist)
	const headerFile = path.join(dist, '_headers')
	const rules: HeaderRule[] = existsSync(headerFile)
		? parseHeaderRules(readFileSync(headerFile, 'utf8'))
		: []

	const seen: [string, Headers][] = []
	async function get(relative: string, init: RequestInit = {}): Promise<Fetched | null> {
		const target = new URL(relative.replace(/^\//, ''), base)
		try {
			const response = await fetch(target, {
				redirect: 'manual',
				signal: AbortSignal.timeout(15_000),
				...init,
			})
			const body = new Uint8Array(await response.arrayBuffer())
			seen.push([target.pathname, response.headers])
			return { status: response.status, headers: response.headers, body }
		} catch (error) {
			fail(`${target.href}: ${error instanceof Error ? error.message : String(error)}`)
			return null
		}
	}
	const text = (fetched: Fetched) => new TextDecoder().decode(fetched.body)

	// 1. The shell and /healthz report the build being deployed.
	const shell = await get('')
	let shellText = ''
	if (shell) {
		shellText = text(shell)
		const served = buildIdOf(shellText)
		if (shell.status !== 200) fail(`index.html: status ${shell.status}`)
		else if (served !== expected) fail(`index.html has build id ${served}, expected ${expected}`)
		else ok(`index.html has build id ${expected}`)
	}
	const health = await get('healthz')
	if (health) {
		let reported: unknown = null
		try {
			reported = (JSON.parse(text(health)) as { buildId?: unknown }).buildId
		} catch {}
		if (health.status !== 200 || reported !== expected) {
			fail(`/healthz: status ${health.status}, build id ${String(reported)}, expected ${expected}`)
		} else ok(`/healthz reports ${expected}`)
	}

	// 2. A missing file is a real 404, not the app shell.
	const missing = await get('assets/does-not-exist.js')
	if (missing) {
		const body = text(missing)
		if (missing.status !== 404) fail(`missing file: status ${missing.status}, expected 404`)
		else if (body.includes('fjader-build') || (shellText !== '' && body === shellText)) {
			fail('missing file: the 404 body is the app shell')
		} else ok('missing file answers 404 without the app shell')
	}

	// 3. .wasm is served as application/wasm.
	const wasm = files.filter((file) => file.endsWith('.wasm'))
	if (wasm.length === 0) skip('application/wasm: the build has no .wasm file')
	for (const file of wasm) {
		const fetched = await get(file)
		const type = fetched?.headers.get('content-type')
		if (fetched && (fetched.status !== 200 || type !== 'application/wasm')) {
			fail(`${file}: status ${fetched.status}, Content-Type ${type}, expected application/wasm`)
		} else if (fetched) ok(`${file} is application/wasm`)
	}

	// 4. Every file in the precache list answers 200.
	const precacheFile = path.join(dist, 'precache.json')
	if (!existsSync(precacheFile)) {
		skip('precache list: the build has none (package 02 adds it)')
	} else {
		let list: unknown = null
		try {
			list = JSON.parse(readFileSync(precacheFile, 'utf8'))
		} catch {}
		if (!Array.isArray(list) || !list.every((entry) => typeof entry === 'string')) {
			fail('precache.json is not a list of URLs')
		} else {
			const bad: string[] = []
			for (const entry of list as string[]) {
				const fetched = await get(entry)
				if (fetched && fetched.status !== 200) bad.push(`${entry} (${fetched.status})`)
			}
			if (bad.length > 0) fail(`precache list: ${bad.join(', ')}`)
			else ok(`all ${list.length} precached files answer 200`)
		}
	}

	// 5. Cache headers: the 404 always; the others where the build's _headers has a rule for them.
	const missingCache = missing?.headers.get('cache-control') ?? ''
	if (missing && !/\bno-store\b/i.test(missingCache)) {
		fail(`404: Cache-Control "${missingCache}", expected no-store`)
	} else if (missing) ok('404 has Cache-Control: no-store')
	const asset = files.find((file) => file.startsWith('assets/'))
	const expectations: [path: string, directive: string, present: boolean][] = [
		['/', 'no-store', true],
		['/index.html', 'no-store', true],
		['/sw.js', 'no-cache', files.includes('sw.js')],
		['/manifest.webmanifest', 'no-cache', files.includes('manifest.webmanifest')],
		[`/${asset ?? 'assets/'}`, 'immutable', asset !== undefined],
	]
	for (const [pathname, directive, present] of expectations) {
		if (!present) {
			skip(`Cache-Control ${directive} for ${pathname}: not in the build`)
			continue
		}
		if (headersFor(rules, pathname).get('cache-control') === null) {
			skip(`Cache-Control ${directive} for ${pathname}: no _headers rule for it`)
			continue
		}
		const fetched = await get(pathname, { method: 'HEAD' })
		const value = fetched?.headers.get('cache-control') ?? ''
		if (fetched && !new RegExp(`\\b${directive}\\b`, 'i').test(value)) {
			fail(`${pathname}: Cache-Control "${value}", expected ${directive}`)
		} else if (fetched) ok(`${pathname} has Cache-Control ${directive}`)
	}

	// Budget: the initial files, as transferred with the server's compression.
	if (shell) {
		const initial = new Set<string>(['', ...initialFilesOf(shellText)])
		for (const file of files) {
			if (file.endsWith('.wasm') || /^assets\/[^/]*worker[^/]*\.js$/i.test(file)) initial.add(file)
		}
		let total = 0
		const sizes: string[] = []
		for (const file of initial) {
			const fetched = await get(file, {
				headers: { 'Accept-Encoding': 'gzip' },
				decompress: false,
			} as RequestInit)
			if (!fetched) continue
			total += fetched.body.byteLength
			sizes.push(`${file || 'index.html'} ${fetched.body.byteLength}`)
		}
		lines.push(`info  initial transfer: ${total} bytes (${sizes.join(', ')})`)
		if (total > INITIAL_TRANSFER_BUDGET) {
			fail(`initial transfer ${total} bytes exceeds the budget of ${INITIAL_TRANSFER_BUDGET}`)
		} else ok(`initial transfer within ${INITIAL_TRANSFER_BUDGET} bytes`)
	}

	// 6. No cross-origin isolation headers on any response.
	const isolated = seen.filter(
		([, headers]) =>
			headers.has('cross-origin-opener-policy') || headers.has('cross-origin-embedder-policy'),
	)
	if (isolated.length > 0) {
		fail(`COOP/COEP headers on ${[...new Set(isolated.map(([p]) => p))].join(', ')}`)
	} else ok(`no COOP/COEP on ${seen.length} responses`)

	return { failures, lines }
}

const USAGE = 'usage: bun scripts/check-deploy.ts [--dist <dir>] [--build-id <id>] <url>'

/** The command line, or an error message. */
export function parseArgs(args: string[]): CheckOptions | string {
	let dist = 'dist'
	let buildId: string | undefined
	let url: string | undefined
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] ?? ''
		if (arg === '--dist' || arg === '--build-id') {
			const value = args[++i]
			if (value === undefined || value === '' || value.startsWith('-')) {
				return `${arg} needs a value\n${USAGE}`
			}
			if (arg === '--dist') dist = value
			else buildId = value
		} else if (arg.startsWith('-')) return `unknown option ${arg}\n${USAGE}`
		else if (url !== undefined) return `more than one URL\n${USAGE}`
		else url = arg
	}
	return url === undefined ? USAGE : { url, dist, buildId }
}

if (import.meta.main) {
	const options = parseArgs(process.argv.slice(2))
	if (typeof options === 'string') {
		console.error(options)
		process.exit(2)
	}
	const { failures, lines } = await checkDeploy(options)
	for (const line of lines) console.log(line)
	if (failures.length > 0) {
		console.error(`check-deploy: ${failures.length} check(s) failed for ${options.url}`)
		process.exit(1)
	}
	console.log(`check-deploy: all checks passed for ${options.url}`)
}
