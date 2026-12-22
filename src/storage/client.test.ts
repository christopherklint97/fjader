// The client's requests, events and recovery (docs/specs/03-storage-worker.md, criterion 18 on the
// Node side), with in-process workers standing in for Web Workers.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { NodeRow } from '../model/types'
import { createStorageClient, StorageRequestError, type WorkerLike } from './client'
import type { ToWorker } from './messages'
import type { StorageClient, StorageEvent } from './protocol'
import { type Faults, noFaults, withFaults } from './worker/faults'
import { createWorker } from './worker/index'
import { LockTable, type NodeEnv, nodeEnv } from './worker/testing/node-env'
import { FAST } from './worker/testing/run'
import { storedText, Typist } from './worker/testing/typist'

/** A worker in this thread. terminate() ends it as a browser would: its lock and database are
 * let go and it never answers again. */
class FakeWorker implements WorkerLike {
	private listeners = new Map<string, Set<(e: Event) => void>>()
	private dead = false
	/** A hung worker receives messages but never acts on them. */
	hung = false
	private releases: (() => void)[] = []
	private inner

	constructor(env: NodeEnv, faults: Faults) {
		const own: NodeEnv = {
			...env,
			lock: async (id, onWaiting) => {
				const release = await env.lock(id, onWaiting)
				this.releases.push(release)
				return release
			},
			openDatabase: async (id) => withFaults(await env.openDatabase(id), faults),
		}
		this.inner = createWorker(
			own,
			(message) => {
				if (this.dead) return
				queueMicrotask(() =>
					this.dispatch('message', new MessageEvent('message', { data: message })),
				)
			},
			FAST,
		)
	}

	postMessage(message: ToWorker): void {
		if (this.dead) return
		const copy = structuredClone(message)
		queueMicrotask(() => {
			if (!this.dead && !this.hung) this.inner.receive(copy)
		})
	}

	terminate(): void {
		if (this.dead) return
		this.dead = true
		const session = this.inner.session()
		session?.queue.stop()
		session?.db.close().catch(() => {})
		for (const release of this.releases) release()
	}

	/** The worker dies on its own. */
	crash(): void {
		this.terminate()
		this.dispatch('error', new Event('error'))
	}

	addEventListener(type: string, listener: (e: Event) => void): void {
		const set = this.listeners.get(type) ?? new Set()
		set.add(listener)
		this.listeners.set(type, set)
	}

	removeEventListener(type: string, listener: (e: Event) => void): void {
		this.listeners.get(type)?.delete(listener)
	}

	private dispatch(type: string, event: Event): void {
		for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event)
	}
}

let root: string
let env: NodeEnv
let faults: Faults
let spawned: FakeWorker[]
let client: StorageClient
let events: StorageEvent[]

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'fjader-03-'))
	env = nodeEnv(root, new LockTable())
	faults = noFaults()
	spawned = []
	client = createStorageClient({
		createWorker: () => {
			const worker = new FakeWorker(env, faults)
			spawned.push(worker)
			return worker
		},
		available: () => true,
	})
	events = []
	client.on((e) => events.push(e))
})

afterEach(async () => {
	await client.close().catch(() => {})
	for (const w of spawned) w.terminate()
	rmSync(root, { recursive: true, force: true })
})

function until(pred: (e: StorageEvent) => boolean, ms = 3000): Promise<StorageEvent> {
	const seen = events.find(pred)
	if (seen) return Promise.resolve(seen)
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('timed out waiting for an event')), ms)
		const off = client.on((e) => {
			if (!pred(e)) return
			clearTimeout(timer)
			off()
			resolve(e)
		})
	})
}

async function openScene(): Promise<Typist> {
	await client.open({ projectId: 'p1', create: { title: 'T', lang: 'en' } })
	const tree = await client.loadTree()
	const scene = tree.find((n: NodeRow) => n.kind === 'scene') as NodeRow
	const [doc] = await client.openDocs([scene.id])
	return new Typist(scene.id, doc ?? null)
}

/** Sends updates the way the SceneStore does: holds each until it is durable, re-sends all
 * held ones after `restarted`. */
function holder(typist: Typist) {
	const held = new Map<number, Uint8Array>()
	client.on((e) => {
		if (e.type === 'durable' && e.sceneId === typist.sceneId) {
			for (const seq of held.keys()) if (seq <= e.seq) held.delete(seq)
		}
		if (e.type === 'restarted') {
			for (const [seq, bytes] of [...held].sort((a, b) => a[0] - b[0])) {
				client.appendUpdate(typist.sceneId, seq, bytes)
			}
		}
	})
	return {
		held,
		type() {
			const u = typist.next()
			held.set(u.seq, u.bytes)
			client.appendUpdate(typist.sceneId, u.seq, u.bytes)
		},
	}
}

async function rejection(promise: Promise<unknown>): Promise<StorageRequestError> {
	try {
		await promise
	} catch (error) {
		return error as StorageRequestError
	}
	throw new Error('expected a rejection')
}

describe('client', () => {
	test('requests resolve, failures reject with a StorageRequestError', async () => {
		const typist = await openScene()
		expect((await client.getMeta()).title).toBe('T')
		const error = await rejection(client.openDocs(['nope']))
		expect(error).toBeInstanceOf(StorageRequestError)
		expect(error).toBeInstanceOf(Error)
		expect(error.code).toBe('not-found')
		const u = typist.type('hi')
		client.appendUpdate(typist.sceneId, u.seq, u.bytes)
		await until((e) => e.type === 'durable' && e.seq === 1)
		const error2 = await rejection(client.search({ text: 'x' } as never, 5))
		expect(error2.code).toBe('not-implemented')
	})

	test('open rejects with unavailable without OPFS, and when a project is open', async () => {
		const none = createStorageClient({
			createWorker: () => new FakeWorker(env, faults),
			available: () => false,
		})
		expect(
			(await rejection(none.open({ projectId: 'p1', create: { title: 'T', lang: 'en' } }))).code,
		).toBe('unavailable')
		await openScene()
		expect((await rejection(client.open({ projectId: 'p2' }))).code).toBe('invalid')
	})

	test('a worker that dies while opening rejects open with unavailable', async () => {
		const dying = createStorageClient({
			createWorker: () => {
				const w = new FakeWorker(env, faults)
				queueMicrotask(() => w.crash())
				return w
			},
			available: () => true,
		})
		expect((await rejection(dying.open({ projectId: 'p1' }))).code).toBe('unavailable')
	})

	test('close then open another project', async () => {
		await openScene()
		await client.close()
		await client.open({ projectId: 'p2', create: { title: 'Two', lang: 'en' } })
		expect((await client.getMeta()).projectId).toBe('p2')
		await client.close()
		await client.open({ projectId: 'p1' })
		expect((await client.getMeta()).title).toBe('T')
	})
})

describe('projectFile (package 13)', () => {
	test('with no project open, a worker of its own reads the file and ends', async () => {
		await client.open({ projectId: 'p1', create: { title: 'T', lang: 'en' } })
		await client.close()
		const before = spawned.length
		const bytes = await client.projectFile('p1')
		expect(new TextDecoder().decode(bytes.subarray(0, 15))).toBe('SQLite format 3')
		expect(spawned.length).toBe(before + 1)
		// The client is free again: a project opens afterwards.
		await client.open({ projectId: 'p1' })
		expect(await client.projectFile('p1')).toEqual(bytes)
		const other = await client.projectFile('p2').catch((e: StorageRequestError) => e.code)
		expect(other).toBe('invalid')
	})

	test('a missing project rejects with not-found and leaves the client free', async () => {
		const code = await client.projectFile('none').catch((e: StorageRequestError) => e.code)
		expect(code).toBe('not-found')
		await client.open({ projectId: 'p1', create: { title: 'T', lang: 'en' } })
	})

	test('checkProject: a closed project in a worker of its own, the open one in its worker', async () => {
		await client.open({ projectId: 'p1', create: { title: 'T', lang: 'en' } })
		await client.close()
		const before = spawned.length
		expect(await client.checkProject('p1')).toEqual({ ok: true, detail: 'ok' })
		expect(spawned.length).toBe(before + 1)
		await client.open({ projectId: 'p1' })
		expect(await client.checkProject('p1')).toEqual({ ok: true, detail: 'ok' })
		expect(spawned.length).toBe(before + 2)
		const other = await client.checkProject('p2').catch((e: StorageRequestError) => e.code)
		expect(other).toBe('invalid')
	})
})

describe('restart (18)', () => {
	test('restart() rejects pending requests with io, emits restarted, re-sent updates are stored once', async () => {
		const typist = await openScene()
		const h = holder(typist)
		for (let i = 0; i < 10; i++) h.type()
		const pending = client.loadTree()
		const restarted = client.restart()
		expect((await rejection(pending)).code).toBe('io')
		await restarted
		expect(events.some((e) => e.type === 'restarted')).toBe(true)
		expect(events.some((e) => e.type === 'lock-waiting')).toBe(false)
		expect(spawned.length).toBe(2)
		for (let i = 0; i < 10; i++) h.type()
		await client.flush()
		expect(h.held.size).toBe(0)
		const [doc] = await client.openDocs([typist.sceneId])
		expect(doc?.lastSeq).toBe(20)
		expect(storedText(doc as never)).toBe(typist.text())
	})

	test('a crashed worker is restarted', async () => {
		const typist = await openScene()
		const h = holder(typist)
		for (let i = 0; i < 5; i++) h.type()
		spawned[0]?.crash()
		await until((e) => e.type === 'restarted')
		await client.flush()
		expect(h.held.size).toBe(0)
		const [doc] = await client.openDocs([typist.sceneId])
		expect(storedText(doc as never)).toBe(typist.text())
	})

	test('a worker that dies right after a restart is restarted again', async () => {
		const typist = await openScene()
		const h = holder(typist)
		await client.restart()
		h.type()
		spawned[1]?.crash()
		await until((e) => e.type === 'restarted' && spawned.length === 3)
		await client.flush()
		expect(h.held.size).toBe(0)
		expect(events.some((e) => e.type === 'stopped')).toBe(false)
	})

	test('a worker that dies while a restart opens it stops storage instead of hanging', async () => {
		let dieOnSpawn = false
		const dying = createStorageClient({
			createWorker: () => {
				const w = new FakeWorker(env, faults)
				if (dieOnSpawn) queueMicrotask(() => w.crash())
				return w
			},
			available: () => true,
		})
		const seen: StorageEvent[] = []
		dying.on((e) => seen.push(e))
		await dying.open({ projectId: 'p2', create: { title: 'T', lang: 'en' } })
		dieOnSpawn = true
		expect((await rejection(dying.restart())).code).toBe('unavailable')
		expect(seen.map((e) => e.type)).toEqual(['stopped'])
		await dying.close()
	})

	test('a worker that stops answering is restarted; its pending request rejects with io', async () => {
		const workers: FakeWorker[] = []
		const watched = createStorageClient({
			createWorker: () => {
				const w = new FakeWorker(env, faults)
				workers.push(w)
				return w
			},
			available: () => true,
			requestTimeoutMs: 80,
		})
		const seen: StorageEvent[] = []
		watched.on((e) => seen.push(e))
		await watched.open({ projectId: 'p3', create: { title: 'T', lang: 'en' } })
		;(workers[0] as FakeWorker).hung = true
		const pending = watched.loadTree()
		expect((await rejection(pending)).code).toBe('io')
		await Bun.sleep(20)
		expect(seen.map((e) => e.type)).toContain('restarted')
		expect(workers.length).toBe(2)
		expect((await watched.loadTree()).length).toBe(1)
		await watched.close()
	})

	test('too many restarts stop storage', async () => {
		await openScene()
		await client.restart()
		await client.restart()
		await client.restart()
		spawned[3]?.crash()
		const stopped = await until((e) => e.type === 'stopped')
		expect(stopped).toMatchObject({ error: { code: 'io' } })
		expect(spawned.length).toBe(4)
	})

	test('three failed commits restart the worker; three more stop storage', async () => {
		const typist = await openScene()
		const h = holder(typist)
		faults.failCommits = 3
		h.type()
		await until((e) => e.type === 'restarted')
		expect(
			events
				.filter((e) => e.type === 'write-error')
				.map((e) => e.type === 'write-error' && e.attempts),
		).toEqual([1, 2, 3])
		faults.failCommits = 3
		const stopped = await until((e) => e.type === 'stopped')
		expect(stopped).toMatchObject({ type: 'stopped', error: { code: 'io' } })
		expect((await rejection(client.getMeta())).code).toBe('io')
		// After a stop the project can be closed and opened again by the user.
		await client.close()
		faults.failCommits = 0
		await client.open({ projectId: 'p1' })
		const tree = await client.loadTree()
		expect(tree.length).toBe(1)
	})

	test('a restarted worker that stores again is trusted again', async () => {
		const typist = await openScene()
		const h = holder(typist)
		faults.failCommits = 3
		h.type()
		await until((e) => e.type === 'restarted')
		await until((e) => e.type === 'durable')
		expect(h.held.size).toBe(0)
		events.length = 0
		faults.failCommits = 3
		h.type()
		await until((e) => e.type === 'restarted')
		await until((e) => e.type === 'durable')
		expect(events.some((e) => e.type === 'stopped')).toBe(false)
	})
})
