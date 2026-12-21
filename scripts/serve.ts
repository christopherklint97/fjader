// The static server for tests, previews and (package 17) the deployed container image, so that
// tests and production share one implementation of the header table (architecture.md section 11).
//
//   bun scripts/serve.ts [dir]      serves dir (default: dist) on $PORT (default: 8080)
//
// It answers a missing file with a real 404 (never the app shell), sends application/wasm for
// .wasm, applies the rules in <dir>/_headers, never serves a path outside <dir>, and answers
// GET /healthz with the build id read from <dir>/index.html. Text, JSON and WASM files are sent
// gzip-compressed to clients that accept it; they are compressed once, at start, and kept in
// memory.
import { readdirSync, readFileSync, realpathSync, type Stats, statSync } from 'node:fs'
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
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.avif': 'image/avif',
	'.xml': 'application/xml; charset=utf-8',
	'.ico': 'image/x-icon',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.otf': 'font/otf',
	'.ttf': 'font/ttf',
	'.txt': 'text/plain; charset=utf-8',
}

export function contentTypeOf(file: string): string {
	return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/** Extensions whose files are sent gzip-compressed when the request accepts it. */
const COMPRESSIBLE = new Set([
	'.html',
	'.js',
	'.mjs',
	'.css',
	'.json',
	'.map',
	'.webmanifest',
	'.wasm',
	'.svg',
	'.txt',
	'.xml',
])

/** Whether an Accept-Encoding header allows gzip (and does not refuse it with q=0). */
export function acceptsGzip(acceptEncoding: string | null): boolean {
	let wildcard: boolean | null = null
	for (const part of (acceptEncoding ?? '').split(',')) {
		const [coding = '', ...params] = part.split(';').map((p) => p.trim().toLowerCase())
		const q = params.find((p) => p.startsWith('q='))
		const allowed = q === undefined || Number(q.slice(2)) > 0
		if (coding === 'gzip') return allowed
		if (coding === '*') wildcard = allowed
	}
	return wildcard ?? false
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

function statOf(file: string): Stats | null {
	try {
		return statSync(file)
	} catch {
		return null
	}
}

function isFile(file: string): boolean {
	return statOf(file)?.isFile() ?? false
}

/** The storage test harness build (docs/specs/03-storage-worker.md), served under /harness/
 * when it exists beside the served directory. It is never part of dist/ or the image. */
export const HARNESS_PREFIX = '/harness'

export function createHandler(
	dir: string,
	harnessDir: string | null = path.join(path.dirname(path.resolve(dir)), 'dist-harness'),
): (request: Request) => Promise<Response> {
	const root = realpathSync(path.resolve(dir))
	const harness =
		harnessDir !== null && (statOf(harnessDir)?.isDirectory() ?? false)
			? createHandler(harnessDir, null)
			: null
	const headerFile = path.join(root, '_headers')
	const rules = isFile(headerFile) ? parseHeaderRules(readFileSync(headerFile, 'utf8')) : []
	/** Compressed bodies by file, valid while the file's size and modification time match. */
	const gzipped = new Map<
		string,
		{ size: number; mtimeMs: number; body: Uint8Array<ArrayBuffer> | null }
	>()

	/** The gzip body of a file, or null when compressing does not make it smaller. */
	function gzipOf(file: string): Uint8Array<ArrayBuffer> | null {
		const stats = statOf(file)
		if (stats === null) return null
		const cached = gzipped.get(file)
		if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) return cached.body
		const raw = readFileSync(file)
		const compressed = Bun.gzipSync(raw)
		const body = compressed.byteLength < raw.byteLength ? compressed : null
		gzipped.set(file, { size: stats.size, mtimeMs: stats.mtimeMs, body })
		return body
	}

	// Compress the build once, before the first request. A file that changes later (only in
	// development) is compressed again when it is next requested.
	for (const relative of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
		const file = path.join(root, relative)
		if (COMPRESSIBLE.has(path.extname(file).toLowerCase()) && isFile(file)) gzipOf(file)
	}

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

	/** The file under root that a URL path names, with the decoded path the header rules are
	 * matched against, or null. A path that is not already in normal form (an encoded '..' or
	 * '/', a doubled slash) is refused, so that the rules and the file always see the same path. */
	function resolve(pathname: string): { file: string; decoded: string } | null {
		let decoded: string
		try {
			decoded = decodeURIComponent(pathname)
		} catch {
			return null
		}
		if (decoded.includes('\0') || !decoded.startsWith('/')) return null
		if (decoded.includes('//') || decoded !== path.posix.normalize(decoded)) return null
		const relative = decoded.endsWith('/') ? `${decoded}index.html` : decoded
		const file = path.resolve(root, `.${relative}`)
		if (!file.startsWith(root + path.sep)) return null
		if (path.dirname(file) === root && HIDDEN.has(path.basename(file))) return null
		if (!isFile(file)) return null
		// A symbolic link must not lead out of the root either.
		const real = realpathSync(file)
		return real.startsWith(root + path.sep) ? { file, decoded } : null
	}

	async function respond(request: Request): Promise<Response> {
		const method = request.method
		if (method !== 'GET' && method !== 'HEAD') {
			return new Response('Method not allowed\n', {
				status: 405,
				headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' },
			})
		}
		const { pathname } = new URL(request.url)
		if (harness && pathname.startsWith(`${HARNESS_PREFIX}/`)) {
			const url = new URL(request.url)
			url.pathname = pathname.slice(HARNESS_PREFIX.length)
			return harness(new Request(url, request))
		}

		if (pathname === '/healthz') {
			const index = path.join(root, 'index.html')
			const buildId = isFile(index) ? buildIdOf(readFileSync(index, 'utf8')) : null
			return Response.json(
				buildId ? { ok: true, buildId } : { ok: false, error: 'no build id in index.html' },
				{
					status: buildId ? 200 : 503,
					headers: { 'Cache-Control': 'no-store' },
				},
			)
		}

		const found = resolve(pathname)
		if (found === null) return notFound()
		const headers = headersFor(rules, found.decoded)
		headers.set('Content-Type', contentTypeOf(found.file))
		if (COMPRESSIBLE.has(path.extname(found.file).toLowerCase())) {
			headers.append('Vary', 'Accept-Encoding')
			const body = acceptsGzip(request.headers.get('accept-encoding')) ? gzipOf(found.file) : null
			if (body !== null) {
				headers.set('Content-Encoding', 'gzip')
				headers.set('Content-Length', String(body.byteLength))
				return new Response(method === 'HEAD' ? null : body, { headers })
			}
		}
		return new Response(method === 'HEAD' ? null : Bun.file(found.file), { headers })
	}

	return async (request) => {
		const response = await respond(request)
		response.headers.set('X-Content-Type-Options', 'nosniff')
		return response
	}
}

/** Any unexpected failure: a plain 500, never a stack trace. */
function serverError(error: Error): Response {
	console.error(error)
	return new Response('Internal server error\n', {
		status: 500,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
			'X-Content-Type-Options': 'nosniff',
		},
	})
}

export function serve(dir: string, port: number) {
	return Bun.serve({ port, development: false, fetch: createHandler(dir), error: serverError })
}

if (import.meta.main) {
	const dir = process.argv[2] ?? 'dist'
	const port = Number(process.env.PORT ?? 8080)
	const server = serve(dir, port)
	console.log(`serving ${dir} on http://localhost:${server.port}`)
}
