import { beforeEach, describe, expect, test } from 'bun:test'
import { memoryProject, setText, textOf, tick, typeAtEnd } from '../../project/test-helpers'
import { currentToasts, dismissToast } from '../../ui/toasts'
import { mergeWithPrevious, splitAtCaret, trashNode } from './actions'

const messages = () => currentToasts().map((toast) => toast.message)

beforeEach(() => {
	for (const toast of currentToasts()) dismissToast(toast.id)
})

describe('mergeWithPrevious', () => {
	async function two() {
		const setup = await memoryProject()
		await setText(setup.project, setup.first, 'First')
		const second = await setup.project.store.createScene(null, setup.first)
		await setText(setup.project, second.id, 'Second')
		return { ...setup, second: second.id }
	}

	test('tells the writer that the text is in both scenes when the scene changed during the merge', async () => {
		const { client, project, second } = await two()
		const flush = client.flush.bind(client)
		let typed = false
		client.flush = async () => {
			if (!typed) {
				typed = true
				await typeAtEnd(project, second, ' more')
			}
			return flush()
		}
		await mergeWithPrevious(project, second)
		expect(messages().join('\n')).toContain('also in the previous scene')
		expect(project.store.trashed()).toHaveLength(0)
	})

	test('does not say that, when the storage failed before anything was copied', async () => {
		const { client, project, first, second } = await two()
		client.failNext('flush', 'io')
		await mergeWithPrevious(project, second)
		expect(messages().join('\n')).not.toContain('also in the previous scene')
		expect(messages().join('\n')).toContain('That did not work')
		expect(project.store.trashed()).toHaveLength(0)
		expect(await textOf(project, first)).toBe('First\nSecond')
	})
})

describe('splitAtCaret', () => {
	test('cuts where the editor says the caret is now, not where it reported last', async () => {
		const { project, first } = await memoryProject()
		await setText(project, first, 'Hello world')
		project.navigator.report('pane', { sceneId: first, offset: 11 })
		// The pane's caret has moved but its report is still waiting for its timer.
		project.navigator.onSync(() => project.navigator.report('pane', { sceneId: first, offset: 5 }))
		const created = await splitAtCaret(project)
		expect(created).not.toBeNull()
		expect(await textOf(project, first)).toBe('Hello')
		expect(await textOf(project, created as string)).toBe(' world')
	})

	test('a held key makes one split', async () => {
		const { project, first } = await memoryProject()
		await setText(project, first, 'Hello world')
		project.navigator.report('pane', { sceneId: first, offset: 5 })
		const results = await Promise.all([
			splitAtCaret(project),
			splitAtCaret(project),
			splitAtCaret(project),
		])
		expect(results.filter(Boolean)).toHaveLength(1)
		expect(project.store.manuscript()).toHaveLength(2)
	})
})

describe('trashNode', () => {
	test('says whether the node went to the Trash', async () => {
		const { client, project, first } = await memoryProject()
		const second = await project.store.createScene(null, first)
		client.failNext('trashNode', 'io')
		expect(await trashNode(project, second.id)).toBe(false)
		expect(project.store.trashed()).toHaveLength(0)
		await tick()
		expect(await trashNode(project, second.id)).toBe(true)
		expect(project.store.trashed().map((row) => row.id)).toEqual([second.id])
	})
})
