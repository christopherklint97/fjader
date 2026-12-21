import { expect, test } from 'bun:test'
import { MemoryStorageClient } from '../storage/testing/memory-client'
import { openProject } from './open'

const lifecycle = { onHidden: () => () => {}, beforeReload: () => () => {} }

test('creates a project and builds its stores', async () => {
	const storage = new MemoryStorageClient()
	const project = await openProject('p1', { title: 'Roman', lang: 'sv' }, { storage, lifecycle })
	expect(project.store.meta().title).toBe('Roman')
	expect(project.store.manuscript()).toHaveLength(1)
	await project.close()
	expect(storage.calls.get('close')).toBe(1)
})

test('a failed open closes the client and rejects with the storage code', async () => {
	const storage = new MemoryStorageClient()
	const error = await openProject('missing', undefined, { storage, lifecycle }).catch((e) => e)
	expect(error.code).toBe('not-found')
	expect(storage.calls.get('close')).toBe(1)
})

test('reports lock-waiting, and an abort while waiting closes the client', async () => {
	const storage = new MemoryStorageClient()
	storage.lock()
	const controller = new AbortController()
	let waiting = 0
	const opening = openProject(
		'p1',
		{ title: 'Roman', lang: 'sv' },
		{ storage, lifecycle, signal: controller.signal, onLockWaiting: () => waiting++ },
	)
	await Bun.sleep(5)
	expect(waiting).toBe(1)
	controller.abort()
	await expect(opening).rejects.toThrow()
	expect(storage.calls.get('close')).toBe(1)
})

test('the project opens once the lock is released', async () => {
	const storage = new MemoryStorageClient()
	storage.lock()
	const opening = openProject('p1', { title: 'Roman', lang: 'sv' }, { storage, lifecycle })
	await Bun.sleep(5)
	storage.unlock()
	const project = await opening
	expect(project.store.meta().title).toBe('Roman')
	await project.close()
})
