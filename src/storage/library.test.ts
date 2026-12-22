// listProjects, deleteProject and newProjectId over a small in-memory OPFS and Web Locks
// (docs/specs/03-storage-worker.md, criterion 14 on the Node side).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { deleteProject, listProjects, newProjectId } from './library'

class FakeFile {
	constructor(public text: string) {}
}

class FakeDir {
	readonly kind = 'directory'
	children = new Map<string, FakeDir | FakeFile>()

	dir(name: string): FakeDir {
		let child = this.children.get(name)
		if (!child) {
			child = new FakeDir()
			this.children.set(name, child)
		}
		return child as FakeDir
	}

	async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
		const child = this.children.get(name)
		if (child instanceof FakeDir) return child
		if (child || !opts?.create) throw new DOMException('missing', 'NotFoundError')
		return this.dir(name)
	}

	async getFileHandle(name: string) {
		const child = this.children.get(name)
		if (!(child instanceof FakeFile)) throw new DOMException('missing', 'NotFoundError')
		return { kind: 'file', getFile: async () => ({ text: async () => child.text }) }
	}

	async removeEntry(name: string) {
		if (!this.children.delete(name)) throw new DOMException('missing', 'NotFoundError')
	}

	async *entries(): AsyncGenerator<[string, { kind: string }]> {
		for (const [name, child] of this.children) {
			yield [name, child instanceof FakeDir ? child : { kind: 'file' }]
		}
	}
}

const held = new Set<string>()
let root: FakeDir
let saved: PropertyDescriptor | undefined

function fakeNavigator(withStorage: boolean) {
	return {
		storage: withStorage ? { getDirectory: async () => root } : {},
		locks: {
			async request(
				name: string,
				opts: { ifAvailable?: boolean },
				fn: (lock: object | null) => Promise<unknown>,
			) {
				if (held.has(name)) {
					if (opts.ifAvailable) return fn(null)
					throw new Error('the fake only grants free locks')
				}
				held.add(name)
				try {
					return await fn({ name })
				} finally {
					held.delete(name)
				}
			},
		},
	}
}

function project(id: string, info: string | null, db = true) {
	const dir = root.dir('fjader').dir('projects').dir(id)
	if (info !== null) dir.children.set('info.json', new FakeFile(info))
	if (db) dir.dir('db')
}

beforeEach(() => {
	root = new FakeDir()
	held.clear()
	saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
	Object.defineProperty(globalThis, 'navigator', { value: fakeNavigator(true), configurable: true })
})

afterEach(() => {
	if (saved) Object.defineProperty(globalThis, 'navigator', saved)
})

describe('library', () => {
	test('14: lists projects from info.json, newest first', async () => {
		expect(await listProjects()).toEqual([])
		const info = (title: string, updatedAt: number) =>
			JSON.stringify({ id: 'x', title, words: 1200, bytes: 4096, updatedAt, schemaVersion: 1 })
		project('old', info('Old', 100))
		project('new', info('New', 300))
		project('broken', '{not json')
		project('none', null)
		root.dir('fjader').dir('projects').children.set('stray.txt', new FakeFile(''))
		const list = await listProjects()
		expect(list.map((p) => [p.id, p.title, p.updatedAt])).toEqual([
			['new', 'New', 300],
			['old', 'Old', 100],
			['broken', '', 0],
			['none', '', 0],
		])
		expect(list[0]).toEqual({
			id: 'new',
			title: 'New',
			words: 1200,
			bytes: 4096,
			updatedAt: 300,
			schemaVersion: 1,
			lastBackupAt: null,
		})
	})

	test('deleteProject removes the directory unless the project is open', async () => {
		project('a', '{}')
		project('b', '{}')
		held.add('fjader:project:a')
		await expect(deleteProject('a')).rejects.toMatchObject({ code: 'io' })
		held.delete('fjader:project:a')
		await deleteProject('a')
		await deleteProject('missing')
		expect((await listProjects()).map((p) => p.id)).toEqual(['b'])
	})

	test('without OPFS both reject with unavailable', async () => {
		Object.defineProperty(globalThis, 'navigator', {
			value: fakeNavigator(false),
			configurable: true,
		})
		await expect(listProjects()).rejects.toMatchObject({ code: 'unavailable' })
		await expect(deleteProject('a')).rejects.toMatchObject({ code: 'unavailable' })
	})

	test('newProjectId is a fresh UUID', () => {
		const a = newProjectId()
		expect(a).toMatch(/^[0-9a-f-]{36}$/)
		expect(newProjectId()).not.toBe(a)
	})
})
