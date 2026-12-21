// The static server for tests, previews and (package 17) the deployed container image, so that
// tests and production share one implementation of the header table (architecture.md section 11).
//
//   bun scripts/serve.ts [dir]      serves dir (default: dist) on $PORT (default: 8080)
//
// It answers a missing file with a real 404 (never the app shell), sends application/wasm for
// .wasm, applies the rules in <dir>/_headers, never serves a path outside <dir>, and answers
// GET /healthz with the build id read from <dir>/index.html.
import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

export interface HeaderRule {
	pattern: RegExp
	headers: [name: string, value: string][]
}

/** Parses the `_headers` format that Cloudflare Pages and Netlify read. */
export function parseHeaderRules(text: string): HeaderRule[] {
	const rules: HeaderRule[] = []
	let current: HeaderRule | null = null
	for (const raw of text.split(/\r?\n/)) {
		if (raw.trim() === '' || raw.trim().startsWith('#')) continue
		if (!/^\s/.test(raw)) {
			current = { pattern: patternToRegExp(raw.trim()), headers: [] }
			rules.push(current)
			continue
		}
		const colon = raw.indexOf(':')
		if (current === null || colon === -1) {
			throw new Error(`_headers: cannot read line "${raw.trim()}"`)
		}
		current.headers.push([raw.slice(0, colon).trim(), raw.slice(colon + 1).trim()])
	}
	return rules
}

function patternToRegExp(pattern: string): RegExp {
	let source = ''
	for (const part of pattern.split(/(\*|:[A-Za-z]\w*)/)) {
		if (part === '*') source += '.*'
		else if (part.startsWith(':') && part.length > 1) source += '[^/]+'
		else source += part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
	}
	return new RegExp(`^${source}$`)
}

/** Every matching rule applies; a header set by several rules is joined with ", ". */
export function headersFor(rules: HeaderRule[], pathname: string): Headers {
	const headers = new Headers()
	for (const rule of rules) {
		if (!rule.pattern.test(pathname)) continue
		for (const [name, value] of rule.headers) headers.append(name, value)
	}
	return headers
}

const HTML = 'text/html; charset=utf-8'

const CONTENT_TYPES: Record<string, string> = {
	'.html': HTML,
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.map': 'application/json; charset=utf-8',
	'.webmanifest': 'application/manifest+json; charset=utf-8',
	'.wasm': 'application/wasm',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.ico': 'image/x-icon',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.txt': 'text/plain; charset=utf-8',
}

export function contentTypeOf(file: string): string {
	return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/** The build id in `<meta name="fjader-build" content="…">`, or null. */
export function buildIdOf(html: string): string | null {
	for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
		if (!/\bname\s*=\s*["']fjader-build["']/i.test(tag)) continue
		const content = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)
		if (content?.[1]) return content[1]
	}
	return null
}

/** Files in the root that exist for the host, not for browsers. */
const HIDDEN = new Set(['_headers'])

function isFile(file: string): boolean {
	try {
		return statSync(file).isFile()
	} catch {
		return false
	}
}

export function createHandler(dir: string): (request: Request) => Promise<Response> {
	const root = realpathSync(path.resolve(dir))
	const headerFile = path.join(root, '_headers')
	const rules = isFile(headerFile) ? parseHeaderRules(readFileSync(headerFile, 'utf8')) : []

	function notFound(): Response {
		const page = path.join(root, '404.html')
		const html = isFile(page)
		return new Response(html ? Bun.file(page) : 'Not found\n', {
			status: 404,
			headers: {
				'Cache-Control': 'no-store',
				'Content-Type': html ? HTML : 'text/plain; charset=utf-8',
			},
		})
	}

	/** The file under root that a URL path names, or null. */
	function resolve(pathname: string): string | null {
		let decoded: string
		try {
			decoded = decodeURIComponent(pathname)
		} catch {
			return null
		}
		if (decoded.includes('\0') || !decoded.startsWith('/')) return null
		if (decoded.endsWith('/')) decoded += 'index.html'
		const file = path.resolve(root, `.${decoded}`)
		if (!file.startsWith(root + path.sep)) return null
		if (path.dirname(file) === root && HIDDEN.has(path.basename(file))) return null
		if (!isFile(file)) return null
		// A symbolic link must not lead out of the root either.
		const real = realpathSync(file)
		return real.startsWith(root + path.sep) ? file : null
	}

	return async (request) => {
		const method = request.method
		if (method !== 'GET' && method !== 'HEAD') {
			return new Response('Method not allowed\n', {
				status: 405,
				headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' },
			})
		}
		const { pathname } = new URL(request.url)

		if (pathname === '/healthz') {
			const index = path.join(root, 'index.html')
			const buildId = isFile(index) ? buildIdOf(readFileSync(index, 'utf8')) : null
			return Response.json(buildId ? { buildId } : { error: 'no build id in index.html' }, {
				status: buildId ? 200 : 503,
				headers: { 'Cache-Control': 'no-store' },
			})
		}

		const file = resolve(pathname)
		if (file === null) return notFound()
		const headers = headersFor(rules, pathname)
		headers.set('Content-Type', contentTypeOf(file))
		return new Response(method === 'HEAD' ? null : Bun.file(file), { headers })
	}
}

export function serve(dir: string, port: number) {
	return Bun.serve({ port, fetch: createHandler(dir) })
}

if (import.meta.main) {
	const dir = process.argv[2] ?? 'dist'
	const port = Number(process.env.PORT ?? 8080)
	const server = serve(dir, port)
	console.log(`serving ${dir} on http://localhost:${server.port}`)
}
