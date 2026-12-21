import { expect, test } from 'bun:test'
import { openMemoryProject } from '../storage/testing/memory-client'
import { createProject } from './project'
import { typeAtEnd } from './test-helpers'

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
