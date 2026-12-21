// The service worker (architecture.md section 11). scripts/build-sw.ts bundles this file into
// dist/sw.js and defines __BUILD_ID__ and __PRECACHE__ in it.
//
// It installs its build completely or not at all, waits until a page tells it to activate (except
// on the very first install), serves the files of its own build only, and deletes every other
// build's cache when it activates.
import { activateBuild, handles, installBuild, respond, type WorkerEnv } from './worker'

declare const __PRECACHE__: readonly string[]

// The parts of the service worker global scope used here (the WebWorker library cannot be loaded
// next to the DOM one).
interface ExtendableEvent extends Event {
	waitUntil(promise: Promise<unknown>): void
}
interface FetchEvent extends ExtendableEvent {
	readonly request: Request
	respondWith(response: Promise<Response>): void
}
interface ExtendableMessageEvent extends ExtendableEvent {
	readonly data: unknown
	readonly ports: readonly MessagePort[]
	readonly source: { postMessage(message: unknown): void } | null
}
interface WorkerScope {
	readonly registration: { readonly scope: string; unregister(): Promise<boolean> }
	readonly caches: CacheStorage
	readonly clients: { claim(): Promise<void> }
	fetch: typeof fetch
	skipWaiting(): Promise<void>
	addEventListener(type: 'install' | 'activate', fn: (event: ExtendableEvent) => void): void
	addEventListener(type: 'fetch', fn: (event: FetchEvent) => void): void
	addEventListener(type: 'message', fn: (event: ExtendableMessageEvent) => void): void
}

const worker = self as unknown as WorkerScope

const env: WorkerEnv = {
	buildId: __BUILD_ID__,
	precache: __PRECACHE__,
	scope: worker.registration.scope,
	caches: worker.caches,
	fetch: (input, init) => worker.fetch(input, init),
}

worker.addEventListener('install', (event) => {
	// A new worker waits for the page (sw/page.ts); the first one, with no page to disturb,
	// activates by itself because no worker is active yet.
	event.waitUntil(installBuild(env))
})

worker.addEventListener('activate', (event) => {
	// A build whose files are gone and cannot be fetched again must not take control: it removes
	// itself, and the next page load starts from the network.
	event.waitUntil(
		activateBuild(env).then((ok) =>
			ok ? worker.clients.claim() : worker.registration.unregister().then(() => {}),
		),
	)
})

worker.addEventListener('fetch', (event) => {
	if (handles(env, event.request)) event.respondWith(respond(env, event.request))
})

worker.addEventListener('message', (event) => {
	const data = event.data as { type?: unknown } | null
	if (data?.type === 'build-id') {
		const reply = { type: 'build-id', buildId: env.buildId }
		const port = event.ports[0]
		if (port) port.postMessage(reply)
		else event.source?.postMessage(reply)
	} else if (data?.type === 'activate') {
		event.waitUntil(worker.skipWaiting())
	}
})
