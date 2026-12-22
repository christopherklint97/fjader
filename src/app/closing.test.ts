import { expect, test } from 'bun:test'
import { memoryProject, typeAtEnd } from '../project/test-helpers'
import { closeProject, discardKept, keptProjects, projectsClosed, takeKept } from './closing'

test('a project that cannot save its changes on close is kept open until it is discarded', async () => {
	const { client, project, first } = await memoryProject({ autoCommit: false })
	const id = project.store.meta().projectId
	await typeAtEnd(project, first, 'held')
	client.emit({ type: 'stopped', error: { code: 'io', message: 'gone' } })
	client.failNext('flush')
	closeProject(project)
	await projectsClosed()
	expect(keptProjects()).toEqual([project])
	expect(client.calls.get('close')).toBeUndefined()

	// Opening it again takes it back; leaving again keeps it again.
	expect(takeKept(id)).toBe(project)
	expect(keptProjects()).toEqual([])
	client.failNext('flush')
	closeProject(project)
	await projectsClosed()
	expect(keptProjects()).toEqual([project])

	await discardKept(id)
	expect(keptProjects()).toEqual([])
	expect(client.calls.get('close')).toBe(1)
})

test('a project that saves everything closes', async () => {
	const { client, project, first } = await memoryProject({ autoCommit: false })
	await typeAtEnd(project, first, 'saved')
	closeProject(project)
	await projectsClosed()
	expect(keptProjects()).toEqual([])
	expect(client.calls.get('close')).toBe(1)
})
