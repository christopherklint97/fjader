import { describe, expect, test } from 'bun:test'
import { createUpdates, type UpdateTimings } from './page'

const TIMINGS: UpdateTimings = {
	quietMs: 60,
	checkMs: 60_000,
	pollMs: 10,
	answerMs: 200,
	takeoverMs: 300,
	guardMs: 30_000,
}

class FakeWorker extends EventTarget {
	state: ServiceWorkerState = 'installed'
	messages: unknown[] = []
	constructor(
		readonly buildId: string,
		private readonly onActivate: (worker: FakeWorker) => void = () => {},
	) {
		super()
	}
	postMessage(message: { type: string }, transfer?: MessagePort[]) {
		this.messages.push(message)
		if (message.type === 'build-id') transfer?.[0]?.postMessage({ buildId: this.buildId })
		if (message.type === 'activate') this.onActivate(this)
	}
	setState(state: ServiceWorkerState) {
		this.state = state
		this.dispatchEvent(new Event('statechange'))
	}
}

class FakeRegistration extends EventTarget {
	active: FakeWorker | null = null
	waiting: FakeWorker | null = null
	installing: FakeWorker | null = null
	updates = 0
	async update() {
		this.updates++
	}
}

class FakeContainer extends EventTarget {
	controller: FakeWorker | null = null
	registration = new FakeRegistration()
	registered: { url: string; options: RegistrationOptions } | null = null
	async register(url: string, options: RegistrationOptions) {
		this.registered = { url, options }
		return this.registration
	}
	/** Makes worker the controller, as a worker's activation does. */
	takeControl(worker: FakeWorker) {
		worker.state = 'activated'
		this.registration.active = worker
		this.registration.waiting = null
		this.controller = worker
		this.dispatchEvent(new Event('controllerchange'))
	}
}

class FakeDocument extends EventTarget {
	visibilityState: DocumentVisibilityState = 'visible'
	hide() {
		this.visibilityState = 'hidden'
		this.dispatchEvent(new Event('visibilitychange'))
	}
}

function setup(opts: { buildId?: string; controller?: string | null } = {}) {
	const log: string[] = []
	const container = new FakeContainer()
	const document = new FakeDocument()
	const session = new Map<string, string>()
	let hiddenFn: (() => void) | null = null
	let flushMs = 0
	if (opts.controller !== null) {
		const active = new FakeWorker(opts.controller ?? 'aaa1111')
		active.state = 'activated'
		container.controller = active
		container.registration.active = active
	}
	const updates = createUpdates({
		container: container as unknown as ServiceWorkerContainer,
		document: document as unknown as Document,
		buildId: opts.buildId ?? 'aaa1111',
		onHidden: (fn) => {
			hiddenFn = fn
			document.addEventListener('visibilitychange', () => {
				if (document.visibilityState === 'hidden') hiddenFn?.()
			})
			return () => {}
		},
		runBeforeReload: async () => {
			log.push('flush start')
			await Bun.sleep(flushMs)
			log.push('flush end')
		},
		reload: () => log.push('reload'),
		session: {
			getItem: (key) => session.get(key) ?? null,
			setItem: (key, value) => {
				session.set(key, value)
			},
		},
		timings: TIMINGS,
	})
	let open = false
	const start = (projectOpen: boolean) => {
		open = projectOpen
		updates.start({ projectOpen: () => open })
	}
	/** A worker of build id that installs and waits; it takes control when told to activate. */
	const install = (id: string) => {
		const worker = new FakeWorker(id, (w) => {
			log.push(`activate ${id}`)
			setTimeout(() => container.takeControl(w), 5)
		})
		worker.state = 'installing'
		container.registration.installing = worker
		container.registration.dispatchEvent(new Event('updatefound'))
		container.registration.installing = null
		container.registration.waiting = worker
		worker.setState('installed')
		return worker
	}
	return {
		updates,
		container,
		document,
		log,
		start,
		install,
		setOpen: (value: boolean) => {
			open = value
		},
		setFlushMs: (ms: number) => {
			flushMs = ms
		},
	}
}

const tick = (ms = 0) => Bun.sleep(ms)

describe('startUpdates', () => {
	test('registers sw.js with updateViaCache none and checks for an update', async () => {
		const s = setup()
		s.start(false)
		await tick(10)
		expect(s.container.registered).toEqual({
			url: './sw.js',
			options: { scope: './', updateViaCache: 'none' },
		})
		expect(s.container.registration.updates).toBe(1)
	})

	test('checks for an update each time the page becomes visible', async () => {
		const s = setup()
		s.start(true)
		await tick(10)
		s.document.visibilityState = 'visible'
		s.document.dispatchEvent(new Event('visibilitychange'))
		expect(s.container.registration.updates).toBe(2)
	})

	test('does nothing without service workers', () => {
		const s = setup()
		const updates = createUpdates({
			container: undefined,
			document: s.document as unknown as Document,
			buildId: 'x',
			onHidden: () => () => {},
			runBeforeReload: async () => {},
			reload: () => s.log.push('reload'),
			session: undefined,
			timings: TIMINGS,
		})
		updates.start({ projectOpen: () => false })
		expect(updates.ready()).toBe(false)
	})
})

describe('a waiting build', () => {
	test('with a project open in a visible page: the notice, and no reload', async () => {
		const s = setup()
		let notified = 0
		s.updates.subscribe(() => notified++)
		s.start(true)
		await tick(10)
		s.install('bbb2222')
		expect(s.updates.ready()).toBe(true)
		expect(notified).toBe(1)
		await tick(100)
		expect(s.log).toEqual([])
	})

	test('is applied when the page is hidden', async () => {
		const s = setup()
		s.start(true)
		await tick(10)
		s.install('bbb2222')
		s.document.hide()
		await tick(50)
		expect(s.log).toEqual([
			'flush start',
			'flush end',
			'activate bbb2222',
			'flush start',
			'flush end',
			'reload',
		])
	})

	test('is applied at once when no project is open', async () => {
		const s = setup()
		s.start(false)
		await tick(10)
		s.install('bbb2222')
		await tick(50)
		expect(s.log).toEqual([
			'flush start',
			'flush end',
			'activate bbb2222',
			'flush start',
			'flush end',
			'reload',
		])
	})

	test('is applied when the project is closed', async () => {
		const s = setup()
		s.start(true)
		await tick(10)
		s.install('bbb2222')
		await tick(30)
		expect(s.log).toEqual([])
		s.setOpen(false)
		await tick(60)
		expect(s.log).toEqual([
			'flush start',
			'flush end',
			'activate bbb2222',
			'flush start',
			'flush end',
			'reload',
		])
	})

	test('a waiting worker found at registration counts', async () => {
		const s = setup()
		const waiting = new FakeWorker('bbb2222')
		s.container.registration.waiting = waiting
		s.start(true)
		await tick(10)
		expect(s.updates.ready()).toBe(true)
	})

	test('a waiting worker that becomes redundant no longer counts', async () => {
		const s = setup()
		s.start(true)
		await tick(10)
		const worker = s.install('bbb2222')
		worker.setState('redundant')
		expect(s.updates.ready()).toBe(false)
	})

	test('the first install is not an update', async () => {
		const s = setup({ controller: null })
		s.start(true)
		await tick(10)
		const worker = new FakeWorker('aaa1111')
		s.container.registration.installing = worker
		s.container.registration.dispatchEvent(new Event('updatefound'))
		worker.setState('installed')
		expect(s.updates.ready()).toBe(false)
	})
})

describe('applyUpdate', () => {
	test('awaits every beforeReload callback, then activates, then reloads', async () => {
		const s = setup()
		s.setFlushMs(40)
		s.start(true)
		await tick(10)
		s.install('bbb2222')
		void s.updates.apply()
		await tick(20)
		expect(s.log).toEqual(['flush start'])
		await tick(80)
		expect(s.log).toEqual([
			'flush start',
			'flush end',
			'activate bbb2222',
			'flush start',
			'flush end',
			'reload',
		])
	})

	test('reloads after the time limit when the new worker never takes control', async () => {
		const s = setup()
		s.start(true)
		await tick(10)
		const worker = s.install('bbb2222')
		worker.postMessage = () => {}
		void s.updates.apply()
		await tick(100)
		expect(s.log).toEqual(['flush start', 'flush end'])
		await tick(TIMINGS.takeoverMs)
		expect(s.log).toEqual(['flush start', 'flush end', 'flush start', 'flush end', 'reload'])
	})

	test('flushes again after the new worker took over, so text typed meanwhile is saved', async () => {
		const s = setup()
		s.start(true)
		await tick(10)
		s.install('bbb2222')
		void s.updates.apply()
		await tick(50)
		const activated = s.log.indexOf('activate bbb2222')
		expect(activated).toBeGreaterThan(0)
		expect(s.log.slice(activated + 1)).toEqual(['flush start', 'flush end', 'reload'])
	})

	test('runs once when called twice', async () => {
		const s = setup()
		s.start(true)
		await tick(10)
		s.install('bbb2222')
		const first = s.updates.apply()
		expect(s.updates.apply()).toBe(first)
		await tick(50)
		expect(s.log.filter((entry) => entry === 'reload')).toEqual(['reload'])
	})
})

describe('the build id check', () => {
	test('a controller of the same build changes nothing', async () => {
		const s = setup()
		s.start(false)
		await tick(30)
		expect(s.updates.ready()).toBe(false)
		expect(s.log).toEqual([])
	})

	test('another build with no project open: reload at once', async () => {
		const s = setup({ controller: 'bbb2222' })
		s.start(false)
		await tick(30)
		expect(s.log).toEqual(['flush start', 'flush end', 'reload'])
	})

	test('a worker that takes control of a page from the network: reload before a project opens', async () => {
		const s = setup({ controller: null })
		s.start(false)
		await tick(10)
		s.container.takeControl(new FakeWorker('bbb2222'))
		await tick(30)
		expect(s.log).toEqual(['flush start', 'flush end', 'reload'])
	})

	test('another build while typing: the notice, and the reload waits for two quiet seconds', async () => {
		const s = setup({ controller: 'bbb2222' })
		s.start(true)
		await tick(20)
		expect(s.updates.ready()).toBe(true)
		// Keys arrive faster than the quiet time: no reload.
		for (let i = 0; i < 6; i++) {
			s.document.dispatchEvent(new Event('keydown'))
			await tick(TIMINGS.quietMs / 3)
		}
		expect(s.log).toEqual([])
		await tick(TIMINGS.quietMs + 30)
		expect(s.log).toEqual(['flush start', 'flush end', 'reload'])
	})

	test('does not reload during an IME composition', async () => {
		const s = setup({ controller: 'bbb2222' })
		s.start(true)
		await tick(20)
		s.document.dispatchEvent(new Event('compositionstart'))
		await tick(TIMINGS.quietMs * 2)
		expect(s.log).toEqual([])
		s.document.dispatchEvent(new Event('compositionend'))
		await tick(TIMINGS.quietMs + 30)
		expect(s.log).toEqual(['flush start', 'flush end', 'reload'])
	})

	test('another build in a hidden page: reload at once', async () => {
		const s = setup({ controller: 'bbb2222' })
		s.document.visibilityState = 'hidden'
		s.start(true)
		await tick(30)
		expect(s.log).toEqual(['flush start', 'flush end', 'reload'])
	})

	test('does not reload for a mismatch twice within the guard time', async () => {
		const s = setup({ controller: 'bbb2222' })
		s.start(false)
		await tick(30)
		expect(s.log).toEqual(['flush start', 'flush end', 'reload'])
		// The same tab after the reload, still under a worker of another build.
		const again = setup({ controller: 'bbb2222' })
		const stored = new Map<string, string>()
		const session = {
			getItem: (k: string) => stored.get(k) ?? null,
			setItem: (k: string, v: string) => void stored.set(k, v),
		}
		const first = createUpdates({
			container: again.container as unknown as ServiceWorkerContainer,
			document: again.document as unknown as Document,
			buildId: 'aaa1111',
			onHidden: () => () => {},
			runBeforeReload: async () => {},
			reload: () => again.log.push('reload'),
			session,
			timings: TIMINGS,
		})
		first.start({ projectOpen: () => false })
		await tick(30)
		const second = createUpdates({
			container: again.container as unknown as ServiceWorkerContainer,
			document: again.document as unknown as Document,
			buildId: 'aaa1111',
			onHidden: () => () => {},
			runBeforeReload: async () => {},
			reload: () => again.log.push('reload'),
			session,
			timings: TIMINGS,
		})
		second.start({ projectOpen: () => false })
		await tick(30)
		expect(again.log).toEqual(['reload'])
		expect(second.ready()).toBe(true)
	})
})
