// The storage harness page's script: puts the storage client and test helpers on `window` for the
// browser tests in tests/e2e/storage*.e2e.ts and tests/perf/storage.perf.ts.
import { docFromYdoc, ydocFromStored } from '../../src/model/convert'
import { prose } from '../../src/model/prose'
import { plainText } from '../../src/model/text'
import { manuscriptOrder } from '../../src/model/tree'
import {
	createStorageClient,
	StorageRequestError,
	startStorageWorker,
	type WorkerLike,
} from '../../src/storage/client'
import { deleteProject, listProjects, newProjectId } from '../../src/storage/library'
import type { ToWorker } from '../../src/storage/messages'
import type { StorageClient, StorageEvent, StoredDoc } from '../../src/storage/protocol'
import { storedText, Typist } from '../../src/storage/worker/testing/typist'

let nextDebugId = -1

/** A client whose worker the test can reach: test hooks, and a crash from outside. */
function harnessClient() {
	let worker: (WorkerLike & Worker) | null = null
	let spawned = 0
	const client: StorageClient = createStorageClient({
		createWorker: () => {
			worker = startStorageWorker() as WorkerLike & Worker
			spawned++
			return worker
		},
	})
	const events: (StorageEvent & { at: number })[] = []
	client.on((e) => events.push({ ...e, at: performance.now() }))

	/** Sends a test hook to the current worker; the harness build answers them. */
	function debug<T = unknown>(op: string, ...args: unknown[]): Promise<T> {
		const target = worker
		if (!target) return Promise.reject(new Error('no worker'))
		const id = nextDebugId--
		return new Promise<T>((resolve, reject) => {
			const onMessage = (e: MessageEvent) => {
				const data = e.data
				if (data?.kind !== 'response' || data.id !== id) return
				target.removeEventListener('message', onMessage)
				if (data.ok) resolve(data.value as T)
				else reject(new StorageRequestError(data.error))
			}
			target.addEventListener('message', onMessage)
			target.postMessage({ kind: 'debug', id, op, args } satisfies ToWorker)
		})
	}

	return {
		client,
		events,
		debug,
		sql: <T = unknown[][]>(sql: string, params: unknown[] = []) => debug<T>('sql', sql, params),
		/** How many workers this client has started. */
		spawned: () => spawned,
		/** Ends the worker as a crash would: an error event, and the worker gone. WebKit delivers
		 * no events to a terminated Worker object, so the event goes first. */
		crash() {
			const target = worker
			if (!target) return
			target.dispatchEvent(new Event('error'))
			target.terminate()
		},
		/** Ends the worker without telling the client: its handles and lock are let go. */
		terminate() {
			worker?.terminate()
		},
	}
}

async function projectDir(projectId: string): Promise<FileSystemDirectoryHandle | null> {
	try {
		const root = await navigator.storage.getDirectory()
		const app = await root.getDirectoryHandle('fjader')
		const projects = await app.getDirectoryHandle('projects')
		return await projects.getDirectoryHandle(projectId)
	} catch {
		return null
	}
}

type Entries = AsyncIterable<[string, FileSystemHandle]>
const entries = (dir: FileSystemDirectoryHandle) =>
	(dir as unknown as { entries(): Entries }).entries()

interface DbFile {
	path: string
	name: string
	size: number
	/** SHA-256 of the whole file, when asked for. */
	hash?: string
}

/** Every file under a project's db/ directory: its size and, for the storage layer's files, the
 * database path recorded in the file's first bytes. Readable only while no worker holds the
 * files open. */
async function dbFiles(projectId: string, hash = false): Promise<DbFile[]> {
	const project = await projectDir(projectId)
	if (!project) return []
	const db = await project.getDirectoryHandle('db').catch(() => null)
	if (!db) return []
	const found: DbFile[] = []
	async function walk(dir: FileSystemDirectoryHandle, prefix: string) {
		for await (const [name, handle] of entries(dir)) {
			if (handle.kind === 'directory') {
				await walk(handle as FileSystemDirectoryHandle, `${prefix}${name}/`)
				continue
			}
			const file = await (handle as FileSystemFileHandle).getFile()
			const head = new Uint8Array(await file.slice(0, 512).arrayBuffer())
			const end = head.indexOf(0)
			const entry: DbFile = {
				path: `${prefix}${name}`,
				name: new TextDecoder().decode(head.subarray(0, end < 0 ? head.length : end)),
				size: file.size,
			}
			if (hash) {
				const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
				entry.hash = [...new Uint8Array(digest)]
					.map((b) => b.toString(16).padStart(2, '0'))
					.join('')
			}
			found.push(entry)
		}
	}
	await walk(db, '')
	return found.sort((a, b) => a.path.localeCompare(b.path))
}

/** SHA-256 of a database file of the storage layer as SQLite sees it: the pool file holding it,
 * less the layer's 4096-byte header. Null when there is no such file. Readable only while no
 * worker holds the files open. */
async function poolFileHash(projectId: string, name: string): Promise<string | null> {
	const db = await (await projectDir(projectId))?.getDirectoryHandle('db').catch(() => null)
	if (!db) return null
	async function find(dir: FileSystemDirectoryHandle): Promise<File | null> {
		for await (const [, handle] of entries(dir)) {
			if (handle.kind === 'directory') {
				const found = await find(handle as FileSystemDirectoryHandle)
				if (found) return found
				continue
			}
			const file = await (handle as FileSystemFileHandle).getFile()
			const head = new Uint8Array(await file.slice(0, 512).arrayBuffer())
			const end = head.indexOf(0)
			if (new TextDecoder().decode(head.subarray(0, end < 0 ? head.length : end)) === name) {
				return file
			}
		}
		return null
	}
	const file = await find(db)
	if (!file) return null
	const digest = await crypto.subtle.digest('SHA-256', await file.slice(4096).arrayBuffer())
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function readProjectFile(projectId: string, name: string): Promise<string | null> {
	const project = await projectDir(projectId)
	if (!project) return null
	try {
		return await (await (await project.getFileHandle(name)).getFile()).text()
	} catch {
		return null
	}
}

/** Removes everything the app stored. */
async function clearAll(): Promise<void> {
	const root = await navigator.storage.getDirectory()
	for await (const [name] of entries(root)) await root.removeEntry(name, { recursive: true })
}

async function fixture(): Promise<Uint8Array> {
	const response = await fetch('./fixture.fjader')
	if (!response.ok) throw new Error(`no fixture: ${response.status}`)
	return new Uint8Array(await response.arrayBuffer())
}

/** The time to turn stored bytes into the editor's document. */
function loadDoc(doc: StoredDoc): number {
	const start = performance.now()
	const ydoc = ydocFromStored(doc.state, doc.updates)
	docFromYdoc(ydoc, prose)
	ydoc.destroy()
	return performance.now() - start
}

/** A scene's document as the editor sees it, text and marks, as JSON (the backup round trip
 * compares these). */
function docJson(doc: StoredDoc): string {
	const ydoc = ydocFromStored(doc.state, doc.updates)
	const json = JSON.stringify(docFromYdoc(ydoc, prose).toJSON())
	ydoc.destroy()
	return json
}

/** The text of the first `count` changes of a Typist with this seed, typed from an empty scene. */
function expectedText(sceneId: string, seed: number, count: number): string {
	const typist = new Typist(sceneId, null, seed)
	for (let i = 0; i < count; i++) typist.next()
	return typist.text()
}

/** The text of every paragraph of the live scenes, in manuscript order (the DOCX export test's
 * expected text). */
async function manuscriptParagraphs(client: StorageClient): Promise<string[]> {
	const order = manuscriptOrder(await client.loadTree())
	const paragraphs: string[] = []
	for (let i = 0; i < order.length; i += 50) {
		const docs = new Map(
			(await client.openDocs(order.slice(i, i + 50))).map((d) => [d.sceneId, d] as const),
		)
		for (const id of order.slice(i, i + 50)) {
			const stored = docs.get(id)
			if (!stored) continue
			const doc = docFromYdoc(ydocFromStored(stored.state, stored.updates), prose)
			doc.forEach((block) => {
				if (block.type.name === 'paragraph') paragraphs.push(block.textContent)
			})
		}
	}
	return paragraphs
}

type HarnessClient = ReturnType<typeof harnessClient>

export interface Session extends HarnessClient {
	sceneId: string
	typist: Typist
	/** Types `count` changes into the scene and sends them; returns the last sequence number. */
	type(count?: number): number
	/** Resolves once every change up to seq is durable. */
	durable(seq: number, ms?: number): Promise<void>
}

/** A harness client with the project open and its first scene loaded, as harness.s. */
async function session(
	projectId: string,
	options: { create?: string; seed?: number; client?: HarnessClient } = {},
): Promise<Session> {
	const h = options.client ?? harnessClient()
	await h.client.open(
		options.create ? { projectId, create: { title: options.create, lang: 'en' } } : { projectId },
	)
	const tree = await h.client.loadTree()
	const scene = tree.find((n) => n.kind === 'scene' && n.trashedAt === null)
	if (!scene) throw new Error('the project has no scene')
	const [doc] = await h.client.openDocs([scene.id])
	const typist = new Typist(scene.id, doc ?? null, options.seed ?? 1)
	const s: Session = {
		...h,
		sceneId: scene.id,
		typist,
		type(count = 1) {
			for (let i = 0; i < count; i++) {
				const u = typist.next()
				h.client.appendUpdate(scene.id, u.seq, u.bytes)
			}
			return typist.seq
		},
		durable(seq, ms = 5000) {
			const done = () =>
				h.events.some((e) => e.type === 'durable' && e.sceneId === scene.id && e.seq >= seq)
			if (done()) return Promise.resolve()
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error(`seq ${seq} not durable`)), ms)
				const off = h.client.on(() => {
					if (!done()) return
					clearTimeout(timer)
					off()
					resolve()
				})
			})
		},
	}
	harness.s = s
	return s
}

const harness = {
	s: null as Session | null,
	session,
	createStorageClient,
	harnessClient,
	listProjects,
	deleteProject,
	newProjectId,
	Typist,
	storedText,
	expectedText,
	plainText,
	dbFiles,
	poolFileHash,
	readProjectFile,
	clearAll,
	fixture,
	loadDoc,
	docJson,
	manuscriptParagraphs,
	ready: true,
}

declare global {
	interface Window {
		harness: typeof harness
	}
}

window.harness = harness
