import { describe, expect, test } from 'bun:test'
import { Transform } from 'prosemirror-transform'
import type * as Y from 'yjs'
import { docFromYdoc } from '../model/convert'
import { plainText } from '../model/text'
import { memoryProject, paragraphs, textOf, tick, typeAtEnd } from './test-helpers'

describe('apply', () => {
	test('apply on a scene that is not mounted changes its document and produces a stored update', async () => {
		const { client, project, first } = await memoryProject()
		expect(project.scenes.has(first)).toBe(false)
		await typeAtEnd(project, first, 'Hello')
		expect(await textOf(project, first)).toBe('Hello')
		expect(client.sent.filter((u) => u.sceneId === first)).toHaveLength(1)
		await tick()
		const stored = client.storedYdoc(first)
		expect(stored && plainText(docFromYdoc(stored, project.profile))).toBe('Hello')
		stored?.destroy()
	})

	test('apply on a mounted scene with origin edit goes through the registered editor', async () => {
		const { project, first } = await memoryProject()
		const scene = await project.scenes.acquire(first)
		const calls: string[] = []
		const unmount = project.scenes.mount(first, {
			apply(edit) {
				calls.push('editor')
				const tr = edit(docFromYdoc(scene.ydoc, project.profile))
				expect(tr.docChanged).toBe(true)
			},
		})
		await typeAtEnd(project, first, 'x')
		expect(calls).toEqual(['editor'])
		// A structure change never goes through the editor: the binding would record it as undoable.
		await project.scenes.apply(first, 'structure', (doc) =>
			new Transform(doc).replaceWith(0, doc.content.size, paragraphs('moved').content),
		)
		expect(calls).toEqual(['editor'])
		expect(await textOf(project, first)).toBe('moved')
		unmount()
		project.scenes.release(first)
	})

	test('a structure change is not an undo step', async () => {
		const { project, first } = await memoryProject()
		await project.scenes.apply(first, 'structure', (doc) =>
			new Transform(doc).replaceWith(0, doc.content.size, paragraphs('moved').content),
		)
		expect(project.undo.canUndo()).toBe(false)
	})
})

describe('release', () => {
	test('a scene with neither history nor held updates is destroyed on release and closeDoc is sent', async () => {
		const { client, project, first } = await memoryProject()
		const scene = await project.scenes.acquire(first)
		let destroyed = false
		scene.ydoc.on('destroy', () => {
			destroyed = true
		})
		project.scenes.release(first)
		expect(destroyed).toBe(true)
		expect(project.scenes.has(first)).toBe(false)
		expect(client.closed).toEqual([first])
	})

	test('a scene with undo history stays in memory after release', async () => {
		const { client, project, first } = await memoryProject()
		await typeAtEnd(project, first, 'kept')
		await tick()
		expect(project.scenes.saveState()).toBe('saved')
		expect(project.scenes.has(first)).toBe(true)
		expect(client.closed).toEqual([])
		// Clearing the history lets it go.
		project.undo.clear([first])
		expect(project.scenes.has(first)).toBe(false)
		expect(client.closed).toEqual([first])
	})

	test('a scene with updates not yet durable stays in memory until they are', async () => {
		const { client, project, first } = await memoryProject({ autoCommit: false })
		await project.scenes.apply(first, 'structure', (doc) =>
			new Transform(doc).replaceWith(0, doc.content.size, paragraphs('held').content),
		)
		expect(project.undo.canUndo()).toBe(false)
		expect(project.scenes.has(first)).toBe(true)
		expect(project.scenes.saveState()).toBe('saving')
		client.commit()
		expect(project.scenes.saveState()).toBe('saved')
		expect(project.scenes.has(first)).toBe(false)
		expect(client.closed).toEqual([first])
	})

	test('acquire is counted', async () => {
		const { project, first } = await memoryProject()
		const one = await project.scenes.acquire(first)
		const two = await project.scenes.acquire(first)
		expect(two).toBe(one)
		project.scenes.release(first)
		expect(project.scenes.has(first)).toBe(true)
		project.scenes.release(first)
		expect(project.scenes.has(first)).toBe(false)
	})

	test('prefetch fetches bytes so that acquireNow works without waiting', async () => {
		const { client, project, first } = await memoryProject()
		expect(project.scenes.acquireNow(first)).toBeNull()
		project.scenes.prefetch([first])
		await tick()
		expect(project.scenes.has(first)).toBe(true)
		const scene = project.scenes.acquireNow(first)
		expect(scene?.sceneId).toBe(first)
		expect(client.calls.get('openDocs')).toBe(1)
		project.scenes.release(first)
	})

	test('a scene dropped while a prefetch is in flight is not brought back', async () => {
		const { project, first } = await memoryProject()
		const other = await project.store.createScene(null, first)
		project.scenes.prefetch([other.id])
		project.scenes.drop([other.id])
		await tick()
		expect(project.scenes.has(other.id)).toBe(false)
		expect(project.scenes.acquireNow(other.id)).toBeNull()
		await expect(project.scenes.acquire(other.id)).rejects.toThrow('deleted')
	})
})

describe('the write path', () => {
	test('after restarted, every update not yet durable is sent again with its own number, in order', async () => {
		const { client, project, first } = await memoryProject({ autoCommit: false })
		const second = await project.store.createScene(null, first)
		await typeAtEnd(project, first, 'a')
		await typeAtEnd(project, second.id, 'b')
		await typeAtEnd(project, first, 'c')
		client.commit()
		expect(project.scenes.saveState()).toBe('saved')
		await typeAtEnd(project, first, 'd')
		await typeAtEnd(project, first, 'e')
		await typeAtEnd(project, second.id, 'f')
		const before = client.sent.length
		await client.restart()
		const resent = client.sent.slice(before)
		expect(resent.map((u) => [u.sceneId === first ? 'A' : 'B', u.seq])).toEqual([
			['A', 3],
			['A', 4],
			['B', 2],
		])
		const original = client.sent.slice(before - 3, before)
		expect(resent.map((u) => u.bytes)).toEqual(
			[original[0], original[1], original[2]].map((u) => u?.bytes as Uint8Array),
		)
		client.commit()
		expect(project.scenes.saveState()).toBe('saved')
		expect(await textOf(project, first)).toBe('acde')
		const stored = client.storedYdoc(first) as Y.Doc
		expect(plainText(docFromYdoc(stored, project.profile))).toBe('acde')
	})

	test('together: updates made while it runs are sent in one message when it ends', async () => {
		const { client, project, first } = await memoryProject({ autoCommit: false })
		const second = await project.store.createScene(null, first)
		const before = client.sent.length
		await project.scenes.together(async () => {
			await typeAtEnd(project, first, 'a')
			await project.scenes.together(() => typeAtEnd(project, second.id, 'b'))
			// Nothing has left yet, also after the inner call ended.
			expect(client.sent.length).toBe(before)
			expect(project.scenes.saveState()).toBe('saving')
			// A restart meanwhile sends none of them: they go together at the end.
			await client.restart()
			expect(client.sent.length).toBe(before)
			await typeAtEnd(project, first, 'c')
		})
		expect(client.batches.at(-1)).toBe(3)
		expect(client.sent.slice(before).map((u) => [u.sceneId === first ? 'A' : 'B', u.seq])).toEqual([
			['A', 1],
			['B', 1],
			['A', 2],
		])
		client.commit()
		expect(project.scenes.saveState()).toBe('saved')
		const stored = client.storedYdoc(first) as Y.Doc
		expect(plainText(docFromYdoc(stored, project.profile))).toBe('ac')
	})

	test('a discarded event drops the held updates of that scene', async () => {
		const { client, project, first } = await memoryProject({ autoCommit: false })
		await typeAtEnd(project, first, 'a')
		expect(project.scenes.saveState()).toBe('saving')
		client.emitDiscarded(first, 1)
		expect(project.scenes.saveState()).toBe('saved')
		const before = client.sent.length
		await client.restart()
		expect(client.sent.length).toBe(before)
	})

	test('purging a scene with updates still held sends no further update for it', async () => {
		const { client, project, first } = await memoryProject({ autoCommit: false })
		const other = await project.store.createScene(null, first)
		await typeAtEnd(project, first, 'a')
		await typeAtEnd(project, other.id, 'b')
		const before = client.sent.length
		await project.store.purge([first])
		// purgeNodes commits the queue first; this update is held when the restart comes.
		await typeAtEnd(project, other.id, 'c')
		await client.restart()
		const after = client.sent.slice(before)
		expect(after.some((u) => u.sceneId === first)).toBe(false)
		expect(after.filter((u) => u.sceneId === other.id).length).toBe(2)
	})

	test('save state: an error until durable follows, invalid until reopened, stopped for good', async () => {
		const { client, project, first } = await memoryProject({ autoCommit: false })
		const states: string[] = []
		project.scenes.subscribe(() => states.push(project.scenes.saveState()))
		await typeAtEnd(project, first, 'a')
		await typeAtEnd(project, first, 'b')
		// One announcement per change of state, not per save.
		expect(states).toEqual(['saving'])
		client.emitWriteError('io', first)
		expect(project.scenes.saveState()).toBe('error')
		expect(project.scenes.saveProblem()).toEqual({ kind: 'retrying' })
		client.commit()
		expect(project.scenes.saveState()).toBe('saved')
		// A write-error naming no scene, with nothing held: nothing to retry.
		client.emitWriteError('io')
		expect(project.scenes.saveState()).toBe('saved')
		await typeAtEnd(project, first, 'c')
		client.emitWriteError('io')
		expect(project.scenes.saveState()).toBe('error')
		client.commit()
		expect(project.scenes.saveState()).toBe('saved')
		client.emitWriteError('invalid', first)
		client.commit()
		expect(project.scenes.saveProblem()).toEqual({ kind: 'invalid', sceneIds: [first] })
		// The same object while unchanged, as React's useSyncExternalStore needs.
		expect(project.scenes.saveProblem()).toBe(project.scenes.saveProblem())
		client.emit({ type: 'stopped', error: { code: 'io', message: 'gone' } })
		expect(project.scenes.saveProblem()).toEqual({ kind: 'stopped' })
		expect(states).toEqual([
			'saving',
			'error',
			'saved',
			'saving',
			'error',
			'saved',
			'error',
			'error',
		])
	})

	test('corrupt and quota write-errors are lasting storage problems; quota clears on the next durable write', async () => {
		const { client, project, first } = await memoryProject({ autoCommit: false })
		await typeAtEnd(project, first, 'a')
		client.emitWriteError('quota')
		expect(project.scenes.saveProblem()).toEqual({ kind: 'storage', code: 'quota' })
		client.commit()
		expect(project.scenes.saveProblem()).toBeNull()
		// quick_check failing: a write-error naming no scene, with nothing held.
		client.emitWriteError('corrupt')
		expect(project.scenes.saveState()).toBe('error')
		expect(project.scenes.saveProblem()).toEqual({ kind: 'storage', code: 'corrupt' })
		await typeAtEnd(project, first, 'b')
		client.commit()
		expect(project.scenes.saveProblem()).toEqual({ kind: 'storage', code: 'corrupt' })
		// The same object while it is unchanged (useSyncExternalStore compares it).
		expect(project.scenes.saveProblem()).toBe(project.scenes.saveProblem())
	})
})
