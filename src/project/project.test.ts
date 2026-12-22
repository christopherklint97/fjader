import { describe, expect, test } from 'bun:test'
import { docFromYdoc } from '../model/convert'
import { plainText } from '../model/text'
import type { SceneId } from '../model/types'
import { MemoryStorageError, openMemoryProject } from '../storage/testing/memory-client'
import { createProject } from './project'
import { memoryProject, textOf, typeAtEnd } from './test-helpers'

test('the page being hidden, a reload and closing the project all flush storage', async () => {
	const { client, meta } = await openMemoryProject({ autoCommit: false })
	const hidden: (() => Promise<void>)[] = []
	const reload: (() => Promise<void>)[] = []
	const project = await createProject(client, meta, {
		lifecycle: {
			onHidden: (fn) => {
				hidden.push(fn)
				return () => hidden.splice(hidden.indexOf(fn), 1)
			},
			beforeReload: (fn) => {
				reload.push(fn)
				return () => reload.splice(reload.indexOf(fn), 1)
			},
		},
	})
	const first = project.store.manuscript()[0] as string
	await typeAtEnd(project, first, 'a')
	expect(client.queued()).toHaveLength(1)
	await hidden[0]?.()
	expect(client.queued()).toHaveLength(0)
	expect(client.calls.get('flush')).toBe(1)
	await reload[0]?.()
	expect(client.calls.get('flush')).toBe(2)

	project.navigator.report('pane', { sceneId: first, offset: 1 })
	await project.close()
	expect(client.calls.get('flush')).toBe(3)
	expect(client.calls.get('close')).toBe(1)
	expect(client.storedMeta()?.lastPosition).toEqual({ sceneId: first, offset: 1 })
	expect(hidden).toHaveLength(0)
	expect(reload).toHaveLength(0)
})

test('a reopened project starts at the last position', async () => {
	const { client, meta } = await openMemoryProject()
	const project = await createProject(client, meta)
	const first = project.store.manuscript()[0] as string
	project.navigator.report('pane', { sceneId: first, offset: 0 })
	await project.close()
	const again = await createProject(client, await client.open({ projectId: meta.projectId }))
	expect(again.navigator.current()).toEqual({ sceneId: first, offset: 0 })
	await again.close()
})

describe('close', () => {
	test('a restart during close: the held updates are sent again and stored before the project closes', async () => {
		const { client, project, first } = await memoryProject({ autoCommit: false })
		const { profile } = project
		await typeAtEnd(project, first, 'kept')
		const flush = client.flush.bind(client)
		let restarted = false
		client.flush = async () => {
			if (restarted) return flush()
			restarted = true
			await client.restart()
			throw new MemoryStorageError('io', 'the worker died')
		}
		await project.close()
		const stored = client.storedYdoc(first)
		expect(stored && plainText(docFromYdoc(stored, profile))).toBe('kept')
		expect(client.calls.get('close')).toBe(1)
	})

	test('while saving has stopped, close rejects and keeps the project open; close with discard closes', async () => {
		const { client, project, first } = await memoryProject({ autoCommit: false })
		await typeAtEnd(project, first, 'held')
		client.emit({ type: 'stopped', error: { code: 'io', message: 'gone' } })
		client.failNext('flush')
		await expect(project.close()).rejects.toMatchObject({ code: 'io' })
		expect(client.calls.get('close')).toBeUndefined()
		expect(await textOf(project, first as SceneId)).toBe('held')
		await project.close({ discard: true })
		expect(client.calls.get('close')).toBe(1)
	})
})
