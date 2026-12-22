// Restoring over the memory storage client (docs/specs/11-snapshots.md, criteria 4 to 6; the
// editor-bound ones run in the browser).
import { describe, expect, test } from 'bun:test'
import { Transform } from 'prosemirror-transform'
import { docFromYdoc } from '../../model/convert'
import { kitchenSink } from '../../model/test-docs'
import { plainText } from '../../model/text'
import type { SceneId } from '../../model/types'
import { memoryProject, setText, textOf, tick, typeAtEnd } from '../../project/test-helpers'
import type { Project } from '../../project/types'
import { restoreSnapshot, snapshotDoc } from './restore'

async function docOf(project: Project, sceneId: SceneId) {
	const scene = await project.scenes.acquire(sceneId)
	try {
		return docFromYdoc(scene.ydoc, project.profile)
	} finally {
		project.scenes.release(sceneId)
	}
}

describe('restoreSnapshot', () => {
	test('4: restores the text and keeps what was there as a "Before restore" snapshot', async () => {
		const { project, first, client } = await memoryProject()
		await setText(project, first, 'First version.', 'Second paragraph.')
		const snapshot = await project.storage.createSnapshot(first, 'manual', 'v1')
		await tick(1000)
		await setText(project, first, 'Something else entirely.')
		expect(await textOf(project, first)).toBe('Something else entirely.')

		await restoreSnapshot(project, snapshot.id)
		expect(await textOf(project, first)).toBe('First version.\nSecond paragraph.')

		const kept = (await client.listSnapshots(first)).find((s) => s.kind === 'pre-restore')
		expect(kept).toBeDefined()
		const { state } = await client.getSnapshot(kept?.id as string)
		const probe = snapshotDoc(project, state)
		expect(plainText(probe)).toBe('Something else entirely.')
	})

	test('5: one undo brings back the changed text, and redo the restored one', async () => {
		const { project, first } = await memoryProject()
		await setText(project, first, 'Before.')
		const snapshot = await project.storage.createSnapshot(first, 'manual')
		await typeAtEnd(project, first, ' Typed after, right before the restore.')
		await restoreSnapshot(project, snapshot.id)
		expect(await textOf(project, first)).toBe('Before.')
		await project.undo.undo()
		expect(await textOf(project, first)).toBe('Before. Typed after, right before the restore.')
		await project.undo.redo()
		expect(await textOf(project, first)).toBe('Before.')
	})

	test('6: marks and their generation ids survive', async () => {
		const { project, first } = await memoryProject()
		const sink = kitchenSink()
		await project.scenes.apply(first, 'edit', (doc) => {
			return new Transform(doc).replaceWith(0, doc.content.size, sink.content)
		})
		const snapshot = await project.storage.createSnapshot(first, 'manual')
		await setText(project, first, 'plain')
		await restoreSnapshot(project, snapshot.id)
		const restored = await docOf(project, first)
		expect(restored.eq(sink)).toBe(true)
		let generated = 0
		restored.descendants((node) => {
			for (const mark of node.marks) if (mark.attrs.gen) generated++
		})
		expect(generated).toBeGreaterThan(0)
	})

	test('a snapshot that cannot be read changes nothing', async () => {
		const { project, first, client } = await memoryProject()
		await setText(project, first, 'Keep me.')
		const snapshot = await project.storage.createSnapshot(first, 'manual')
		const stored = (client as unknown as { snapshots: Map<string, { state: Uint8Array }> })
			.snapshots
		const entry = stored.get(snapshot.id)
		if (entry) entry.state = new Uint8Array([9, 9, 9])
		await expect(restoreSnapshot(project, snapshot.id)).rejects.toBeDefined()
		expect(await textOf(project, first)).toBe('Keep me.')
		expect((await client.listSnapshots(first)).map((s) => s.kind)).toEqual(['manual'])
	})
})
