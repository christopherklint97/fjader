// The bookmark handlers over Bun's SQLite (docs/specs/10-navigation.md, criterion 6).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { keyBetween } from '../../model/order'
import type { Bookmark, StorageError } from '../protocol'
import { LockTable, type NodeEnv, nodeEnv } from './testing/node-env'
import { createProject, FAST, node, startWorker, type TestWorker } from './testing/run'

let root: string
let env: NodeEnv
let workers: TestWorker[]

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'fjader-10-'))
	env = nodeEnv(root, new LockTable())
	workers = []
})

afterEach(async () => {
	for (const t of workers) if (t.worker.session()) await t.call('close').catch(() => {})
	rmSync(root, { recursive: true, force: true })
})

function start(): TestWorker {
	const t = startWorker(env, FAST)
	workers.push(t)
	return t
}

const mark = (id: string, sceneId: string, offset: number, label = ''): Bookmark => ({
	id,
	sceneId,
	offset,
	label,
	createdAt: 1000,
})
const ids = async (t: TestWorker) => (await t.call<Bookmark[]>('listBookmarks')).map((b) => b.id)

async function rejection(promise: Promise<unknown>): Promise<StorageError> {
	try {
		await promise
	} catch (error) {
		return error as StorageError
	}
	throw new Error('expected a rejection')
}

/** A project with three scenes: `a`, `b` in a folder before `a`, and `c` last. */
async function setup(t: TestWorker) {
	const { scene } = await createProject(t)
	const folder = node({ id: 'f', kind: 'folder', ord: keyBetween(null, scene.ord) })
	const b = node({ id: 'b', kind: 'scene', ord: 'a0', parentId: 'f' })
	const c = node({ id: 'c', kind: 'scene', ord: keyBetween(scene.ord, null) })
	await t.call('createNodes', [folder, b, c])
	return { a: scene.id, b: b.id, c: c.id, folder: folder.id }
}

describe('bookmark handlers', () => {
	test('put inserts or replaces by id; delete removes', async () => {
		const t = start()
		const { a } = await setup(t)
		await t.call('putBookmark', mark('m1', a, 0))
		await t.call('putBookmark', mark('m1', a, 5, 'Renamed'))
		expect(await t.call('listBookmarks')).toEqual([mark('m1', a, 5, 'Renamed')])
		await t.call('deleteBookmark', 'm1')
		await t.call('deleteBookmark', 'm1')
		expect(await ids(t)).toEqual([])
	})

	test('list is in manuscript order, then by offset', async () => {
		const t = start()
		const { a, b, c } = await setup(t)
		await t.call('putBookmark', mark('c0', c, 0))
		await t.call('putBookmark', mark('a9', a, 9))
		await t.call('putBookmark', mark('a2', a, 2))
		await t.call('putBookmark', mark('b0', b, 0))
		expect(await ids(t)).toEqual(['b0', 'a2', 'a9', 'c0'])
	})

	test('6: a trashed scene (or a trashed folder above it) is not listed; restoring lists it again', async () => {
		const t = start()
		const { a, b, folder } = await setup(t)
		await t.call('putBookmark', mark('ma', a, 0))
		await t.call('putBookmark', mark('mb', b, 0))
		await t.call('trashNode', a)
		expect(await ids(t)).toEqual(['mb'])
		await t.call('trashNode', folder)
		expect(await ids(t)).toEqual([])
		await t.call('restoreNode', folder)
		await t.call('restoreNode', a)
		expect(await ids(t)).toEqual(['mb', 'ma'])
	})

	test('6: deleting a scene for good deletes its bookmarks, and a folder takes its scenes', async () => {
		const t = start()
		const { a, b, c, folder } = await setup(t)
		for (const [i, s] of [a, b, c].entries()) await t.call('putBookmark', mark(`m${i}`, s, 0))
		await t.call('purgeNodes', [a])
		expect(await t.db().all('SELECT id FROM bookmark ORDER BY id')).toEqual([['m1'], ['m2']])
		await t.call('purgeNodes', [folder])
		expect(await t.db().all('SELECT id FROM bookmark')).toEqual([['m2']])
	})

	test('invalid bookmarks are refused and nothing is stored', async () => {
		const t = start()
		const { a, folder } = await setup(t)
		const bad: [Bookmark | object, string][] = [
			[{}, 'invalid'],
			[mark('x', a, -1), 'invalid'],
			[mark('x', a, 1.5), 'invalid'],
			[{ ...mark('x', a, 0), label: 'x'.repeat(201) }, 'invalid'],
			[mark('', a, 0), 'invalid'],
			[mark('x', 'nope', 0), 'not-found'],
			[mark('x', folder, 0), 'invalid'],
		]
		for (const [value, code] of bad) {
			expect([code, (await rejection(t.call('putBookmark', value))).code]).toEqual([code, code])
		}
		expect(await ids(t)).toEqual([])
	})
})
