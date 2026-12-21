// Fixtures for the update-flow tests (docs/specs/02-pwa-updates.md): a test server per test with
// builds A (dist/) and B (dist-b/, built with another build id), and a record of every document
// the browser loads, with the scripts and stylesheets each one loaded.
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { type BrowserContext, test as base, expect, type Page } from '@playwright/test'

const ROOT = path.join(import.meta.dirname, '..', '..', '..')
export const DIST_A = path.join(ROOT, 'dist')
export const DIST_B = path.join(ROOT, 'dist-b')

export interface Build {
	id: string
	precache: string[]
	/** The entry script of index.html, as a path from the root ("/assets/index-1a2b.js"). */
	entry: string
}

function readBuild(dist: string): Build {
	const html = readFileSync(path.join(dist, 'index.html'), 'utf8')
	const id = html.match(/<meta name="fjader-build" content="([^"]+)"/)?.[1]
	const entry = html.match(/<script type="module"[^>]*\ssrc="([^"]+)"/)?.[1]
	if (!id || !entry) throw new Error(`${dist}/index.html has no build id or entry script`)
	const precache = JSON.parse(readFileSync(path.join(dist, 'precache.json'), 'utf8')) as string[]
	return { id, precache, entry: `/${entry.replace(/^\.?\//, '')}` }
}

export const haveBuilds = existsSync(path.join(DIST_A, 'precache.json')) && existsSync(DIST_B)

export interface TestServer {
	url: string
	a: Build
	b: Build
	switchTo(build: 'a' | 'b'): Promise<void>
	switchOnServiceWorker(): Promise<void>
	fault(at: string, kind: '404' | 'shell' | 'index-a'): Promise<void>
	clearFaults(): Promise<void>
	requests(): Promise<string[]>
	resetRequests(): Promise<void>
}

export interface DocumentRecord {
	page: Page
	doc: string
	build: string | null
	url: string
	at: number
}

/** Every top-level document loaded in the context, and what each one loaded. */
export class Documents {
	readonly docs: DocumentRecord[] = []
	readonly resources: { doc: string; build: string | null; url: string }[] = []

	/** The build of each document loaded, in order; only those of page when given. */
	builds(page?: Page): (string | null)[] {
		return this.docs.filter((d) => !page || d.page === page).map((d) => d.build)
	}

	/** Every script and stylesheet a document loaded is in the precache list of its own build. */
	expectConsistent(server: TestServer): void {
		const lists = new Map([
			[server.a.id, server.a.precache],
			[server.b.id, server.b.precache],
		])
		const origin = new URL(server.url).origin
		const mixed: string[] = []
		for (const { build, url } of this.resources) {
			const parsed = new URL(url)
			// sw.js is the worker's script, which WebKit lists among the page's resources when the
			// page registers it or checks for an update; it is not a file of the document.
			if (parsed.origin !== origin || parsed.pathname === '/sw.js') continue
			// Files the recovery tests request on purpose, which exist in no build.
			if (parsed.pathname.startsWith('/assets/missing-')) continue
			if (!/\.(js|css)$/.test(parsed.pathname)) continue
			const list = build ? lists.get(build) : undefined
			if (!list) {
				mixed.push(`${url} loaded by a document of unknown build ${build}`)
			} else if (!list.includes(parsed.pathname.slice(1))) {
				mixed.push(`${url} is not in the precache list of build ${build}`)
			}
		}
		expect(mixed, 'files from another build').toEqual([])
		expect(this.docs.length, 'documents recorded').toBeGreaterThan(0)
	}
}

/** The script that runs at the start of every document and reports it and its resources. */
function reporter() {
	if (window.top !== window) return
	const doc = `${Date.now()}-${Math.random().toString(36).slice(2)}`
	const report = (
		window as unknown as { __fjaderReport: (r: Record<string, unknown>) => Promise<void> }
	).__fjaderReport
	document.addEventListener('DOMContentLoaded', () => {
		const build =
			document.querySelector('meta[name="fjader-build"]')?.getAttribute('content') ?? null
		void report({ type: 'document', doc, build, url: location.href })
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				void report({ type: 'resource', doc, build, url: entry.name })
			}
		}).observe({ type: 'resource', buffered: true })
	})
}

async function recordDocuments(context: BrowserContext): Promise<Documents> {
	const documents = new Documents()
	await context.exposeBinding('__fjaderReport', (source, record: Record<string, string>) => {
		if (record.type === 'document') {
			documents.docs.push({
				page: source.page,
				doc: record.doc ?? '',
				build: record.build ?? null,
				url: record.url ?? '',
				at: Date.now(),
			})
		} else {
			documents.resources.push({
				doc: record.doc ?? '',
				build: record.build ?? null,
				url: record.url ?? '',
			})
		}
	})
	await context.addInitScript(reporter)
	return documents
}

async function startServer(): Promise<{ server: TestServer; process: ChildProcess }> {
	const a = readBuild(DIST_A)
	const b = readBuild(DIST_B)
	if (a.id === b.id) throw new Error(`dist and dist-b have the same build id ${a.id}`)
	const child = spawn('bun', [path.join(import.meta.dirname, 'server.ts'), DIST_A, DIST_B], {
		cwd: ROOT,
		stdio: ['ignore', 'pipe', 'inherit'],
	})
	const port = await new Promise<number>((resolve, reject) => {
		let out = ''
		child.stdout?.on('data', (data: Buffer) => {
			out += data.toString()
			const match = out.match(/port (\d+)/)
			if (match?.[1]) resolve(Number(match[1]))
		})
		child.on('exit', (code) => reject(new Error(`test server exited with ${code}`)))
	})
	const url = `http://localhost:${port}/`
	const call = async (route: string, method = 'POST') => {
		const response = await fetch(new URL(`__test/${route}`, url), { method })
		if (!response.ok) throw new Error(`${route}: ${response.status} ${await response.text()}`)
		return response
	}
	const server: TestServer = {
		url,
		a,
		b,
		switchTo: async (to) => {
			await call(`build?to=${to}`)
		},
		switchOnServiceWorker: async () => {
			await call('switch-on-sw')
		},
		fault: async (at, kind) => {
			await call(`fault?path=${encodeURIComponent(at)}&kind=${kind}`)
		},
		clearFaults: async () => {
			await call('fault', 'DELETE')
		},
		requests: async () =>
			((await (await call('requests', 'GET')).json()) as { paths: string[] }).paths,
		resetRequests: async () => {
			await call('requests/reset')
		},
	}
	return { server, process: child }
}

export const test = base.extend<{ server: TestServer; documents: Documents }>({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright reads a fixture's dependencies from this pattern
	server: async ({}, use) => {
		const { server, process } = await startServer()
		await use(server)
		process.kill()
	},
	// Automatic, so that recording starts before the first page loads in every test.
	documents: [
		async ({ context }, use) => {
			await use(await recordDocuments(context))
		},
		{ auto: true },
	],
})

export { expect }

/** Waits until a service worker controls the page. */
export async function controlled(page: Page): Promise<void> {
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
		timeout: 15_000,
	})
}

/** Asks the browser to look for a new service worker now. */
export async function checkForUpdate(page: Page): Promise<void> {
	await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.getRegistration()
		await registration?.update().catch(() => {})
	})
}

/** The page as if the writer switched away from it: visibilityState hidden and the event. */
export async function hide(page: Page): Promise<void> {
	await page.evaluate(() => {
		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
		Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
		document.dispatchEvent(new Event('visibilitychange'))
	})
}

export async function cacheNames(page: Page): Promise<string[]> {
	return page.evaluate(() => caches.keys())
}

/** Waits until a document of build has loaded (in page, when given). */
export async function expectDocumentOf(
	documents: Documents,
	build: string,
	page?: Page,
	timeout = 10_000,
): Promise<void> {
	await expect.poll(() => documents.builds(page).includes(build), { timeout }).toBe(true)
}
