import { describe, expect, test } from 'bun:test'
import { stateFromDoc } from '../../model/convert'
import { prose } from '../../model/prose'
import type { StorageEvent } from '../protocol'
import { openMemoryProject } from './memory-client'

async function setup() {
	const { client, meta } = await openMemoryProject({ autoCommit: false })
	const events: StorageEvent[] = []
	client.on((e) => events.push(e))
	const [scene] = await client.loadTree()
	return { client, meta, events, sceneId: scene?.id as string }
}

describe('MemoryStorageClient', () => {
	test('creates a project with one empty scene', async () => {
		const { client } = await setup()
		const rows = await client.loadTree()
		expect(rows).toHaveLength(1)
		expect(rows[0]?.kind).toBe('scene')
		const [doc] = await client.openDocs([rows[0]?.id as string])
		expect(doc?.lastSeq).toBe(0)
	})

	test('follows the checks of section 6.4 step 3', async () => {
		const { client, events, sceneId } = await setup()
		const bytes = new Uint8Array([1, 2, 3])
		client.appendUpdate(sceneId, 1, bytes)
		client.appendUpdate(sceneId, 1, bytes)
		client.appendUpdate('gone', 1, bytes)
		client.commit()
		expect(events).toEqual([
			{ type: 'discarded', sceneId: 'gone', seq: 1 },
			{ type: 'durable', sceneId, seq: 1 },
		])
		client.appendUpdate(sceneId, 1, new Uint8Array([9]))
		client.commit()
		expect(events.at(-1)).toMatchObject({
			type: 'write-error',
			sceneId,
			error: { code: 'invalid' },
		})
		expect(client.storedSeq(sceneId)).toBe(1)
	})

	test('restart drops the queue and emits restarted; failNext rejects one call', async () => {
		const { client, events, sceneId } = await setup()
		client.appendUpdate(sceneId, 1, new Uint8Array([1]))
		await client.restart()
		expect(client.queued()).toHaveLength(0)
		expect(events.at(-1)?.type).toBe('restarted')
		client.failNext('loadTree', 'quota')
		await expect(client.loadTree()).rejects.toMatchObject({ code: 'quota' })
		await expect(client.loadTree()).resolves.toHaveLength(1)
	})

	test('a locked open emits lock-waiting and resolves on unlock', async () => {
		const { client, meta } = await setup()
		await client.close()
		client.lock()
		const events: string[] = []
		client.on((e) => events.push(e.type))
		const opening = client.open({ projectId: meta.projectId })
		await new Promise((r) => setTimeout(r, 0))
		expect(events).toEqual(['lock-waiting'])
		client.unlock()
		await expect(opening).resolves.toMatchObject({ projectId: meta.projectId })
	})

	test('stub handlers reject with not-implemented', async () => {
		const { client } = await setup()
		await expect(client.allText()).rejects.toMatchObject({ code: 'not-implemented' })
	})

	test('wordsToday answers the stored total until a compaction writes the day', async () => {
		const { client } = await setup()
		const day = new Date(2026, 5, 2, 9).getTime()
		client.now = () => day
		await expect(client.wordsToday()).resolves.toMatchObject({ startWords: 0, endWords: 0 })
	})

	test("a tree change as the day's first change starts the day before it", async () => {
		const { client } = await setup()
		client.now = () => new Date(2026, 5, 2, 9).getTime()
		const { schema } = prose
		const doc = schema.node('doc', null, [schema.node('paragraph', null, [schema.text('a b c')])])
		const [first] = await client.loadTree()
		await client.createNodes([
			{
				...(first as NonNullable<typeof first>),
				id: 'second',
				ord: 'b0',
				state: stateFromDoc(doc),
			},
		])
		await expect(client.wordsToday()).resolves.toMatchObject({ startWords: 0, endWords: 3 })
		await client.trashNode('second')
		await expect(client.wordsToday()).resolves.toMatchObject({ startWords: 0, endWords: 0 })
	})
})
