// Runs after `vite build` (architecture.md section 11, docs/specs/02-pwa-updates.md):
//
//   bun scripts/build-sw.ts [dir]      dir defaults to dist
//
// Lists every file of the build, index.html first; bundles src/sw/sw.ts into <dir>/sw.js as one
// file with __BUILD_ID__ (read from <dir>/index.html, so that it is the id vite wrote) and
// __PRECACHE__ (the list) defined in it; and writes the list to <dir>/precache.json, which
// scripts/check-deploy.ts reads after a deploy.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { buildIdOf } from './serve'

/** Files in the build that are not part of the app the worker serves: the worker itself, the
 * list, the host's header rules, the host's 404 page, and source maps. */
const NOT_PRECACHED = new Set(['sw.js', 'precache.json', '_headers', '404.html'])

const SW_ENTRY = path.join(import.meta.dir, '..', 'src', 'sw', 'sw.ts')

/** Every file under dir as a relative URL, index.html first and the rest sorted. */
export function precacheList(dir: string): string[] {
	const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
		.filter((file) => statSync(path.join(dir, file)).isFile())
		.map((file) => file.split(path.sep).join('/'))
		.filter((file) => !NOT_PRECACHED.has(file) && !file.endsWith('.map'))
		.sort()
	if (!files.includes('index.html')) throw new Error(`${dir} has no index.html`)
	return ['index.html', ...files.filter((file) => file !== 'index.html')].map((file) =>
		encodeURI(file),
	)
}

/** The service worker for one build, as one classic script. */
export async function bundleServiceWorker(buildId: string, precache: string[]): Promise<string> {
	const result = await Bun.build({
		entrypoints: [SW_ENTRY],
		target: 'browser',
		format: 'iife',
		minify: true,
		define: {
			__BUILD_ID__: JSON.stringify(buildId),
			__PRECACHE__: JSON.stringify(precache),
		},
	})
	const output = result.outputs[0]
	if (!result.success || !output) {
		throw new AggregateError(result.logs, 'bundling src/sw/sw.ts failed')
	}
	return output.text()
}

export async function buildServiceWorker(
	dir: string,
): Promise<{ buildId: string; precache: string[]; bytes: number; gzipBytes: number }> {
	const index = path.join(dir, 'index.html')
	if (!existsSync(index)) throw new Error(`${dir} has no index.html; run vite build first`)
	const buildId = buildIdOf(readFileSync(index, 'utf8'))
	if (!buildId) throw new Error(`${index} has no fjader-build meta tag`)
	const precache = precacheList(dir)
	writeFileSync(path.join(dir, 'sw.js'), await bundleServiceWorker(buildId, precache))
	writeFileSync(path.join(dir, 'precache.json'), `${JSON.stringify(precache, null, '\t')}\n`)
	let bytes = 0
	let gzipBytes = 0
	for (const file of precache) {
		const content = readFileSync(path.join(dir, decodeURI(file)))
		bytes += content.byteLength
		gzipBytes += gzipSync(content).byteLength
	}
	return { buildId, precache, bytes, gzipBytes }
}

if (import.meta.main) {
	const dir = process.argv[2] ?? 'dist'
	const { buildId, precache, bytes, gzipBytes } = await buildServiceWorker(dir)
	console.log(
		`sw.js for build ${buildId}: ${precache.length} precached files, ${bytes} bytes (${gzipBytes} gzip)`,
	)
}
