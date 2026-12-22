import { describe, expect, test } from 'bun:test'
import { docFromYdoc, ydocFromStored } from '../../model/convert'
import { prose } from '../../model/prose'
import { plainText } from '../../model/text'
import { memoryProject, textOf } from '../../project/test-helpers'
import { MemoryStorageClient } from '../../storage/testing/memory-client'
import { blockText, type ImportBlock } from './blocks'
import { addToProject, buildNodes, createFromOutline, docFromBlocks } from './create'
import { split } from './split'

const p = (text: string): ImportBlock => ({ kind: 'paragraph', runs: [{ text }] })
const h = (text: string): ImportBlock => ({ kind: 'heading', level: 1, runs: [{ text }] })
const blocks = [h('One'), p('a'), p('***'), p('b'), h('Two'), p('c')]
const outline = () => split(blocks, 'book.md', { sceneBreaks: 'split', removed: new Set() })

describe('docFromBlocks', () => {
	test('marks, headings, quotes, scene breaks, and an empty scene', () => {
		const doc = docFromBlocks([
			{ kind: 'heading', level: 5, runs: [{ text: 'deep' }] },
			{
				kind: 'paragraph',
				runs: [
					{ text: 'x', em: true, strong: true },
					{ text: 'y', underline: true },
					{ text: 'z', strike: true },
				],
			},
			{ kind: 'blockquote', runs: [{ text: 'q1' }] },
			{ kind: 'blockquote', runs: [{ text: 'q2' }] },
			{ kind: 'scenebreak', runs: [] },
			p('end'),
		])
		doc.check()
		expect(doc.childCount).toBe(5)
		expect(doc.child(0).attrs.level).toBe(3)
		expect(
			doc
				.child(1)
				.child(0)
				.marks.map((m) => m.type.name)
				.sort(),
		).toEqual(['em', 'strong'])
		expect(
			doc
				.child(1)
				.child(1)
				.marks.map((m) => m.type.name),
		).toEqual(['underline'])
		expect(
			doc
				.child(1)
				.child(2)
				.marks.map((m) => m.type.name),
		).toEqual(['strike'])
		expect(doc.child(2).type.name).toBe('blockquote')
		expect(doc.child(2).childCount).toBe(2)
		expect(doc.child(3).type.name).toBe('scene_break')
		const empty = docFromBlocks([])
		empty.check()
		expect(plainText(empty)).toBe('')
	})

	test('imported text carries no provenance mark', () => {
		const doc = docFromBlocks([p('typed')])
		doc.descendants((node) => {
			expect(node.marks.some((m) => m.type.name === 'provenance')).toBe(false)
		})
	})
})

describe('buildNodes', () => {
	test('folders for chapters, scenes inside, keys in order, states that read back', async () => {
		const nodes = await buildNodes(outline(), { after: null })
		expect(nodes.map((n) => `${n.kind}:${n.title}`)).toEqual([
			'folder:One',
			'scene:',
			'scene:',
			'folder:Two',
			'scene:',
		])
		const [one, a, b, two, c] = nodes
		expect(a?.parentId).toBe(one?.id)
		expect(c?.parentId).toBe(two?.id)
		expect((one?.ord as string) < (two?.ord as string)).toBe(true)
		expect((a?.ord as string) < (b?.ord as string)).toBe(true)
		expect(a?.words).toBe(1)
		const text = (n: (typeof nodes)[number]) =>
			plainText(docFromYdoc(ydocFromStored(n.state as Uint8Array, []), prose))
		expect([text(a as never), text(b as never), text(c as never)]).toEqual(['a', 'b', 'c'])
	})

	test('a flat outline is top-level scenes after the given key', async () => {
		const flat = split([p('a'), p('#'), p('b')], 'x.txt', {
			sceneBreaks: 'split',
			removed: new Set(),
		})
		const nodes = await buildNodes(flat, { after: 'a5' })
		expect(nodes.every((n) => n.kind === 'scene' && n.parentId === null && n.ord > 'a5')).toBe(true)
		expect(nodes).toHaveLength(2)
	})

	test('an aborted build stops', async () => {
		const many = split(
			Array.from({ length: 50 }, (_, i) => (i % 2 ? p('#') : p(`t${i}`))),
			'x.txt',
			{
				sceneBreaks: 'split',
				removed: new Set(),
			},
		)
		const controller = new AbortController()
		controller.abort()
		await expect(buildNodes(many, { after: null, signal: controller.signal })).rejects.toThrow()
	})
})

describe('addToProject', () => {
	test('11: appends after the last top-level node and changes nothing else', async () => {
		const { project, first, client } = await memoryProject()
		const folder = await project.store.createFolder(null, first, 'Existing')
		await project.store.createScene(folder.id, null, { title: 'inside' })
		const trashed = await project.store.createScene(null, folder.id, { title: 'gone' })
		await project.store.trash(trashed.id)
		const before = structuredClone([...project.store.children(null), ...project.store.trashed()])
		const beforeText = await textOf(project, first)

		const scenes = await addToProject(project, outline())
		expect(scenes).toBe(3)
		const top = project.store.children(null)
		expect(top.map((r) => r.title)).toEqual(['', 'Existing', 'One', 'Two'])
		expect((top[2]?.ord as string) > (trashed.ord as string)).toBe(true)
		for (const row of before) {
			const now = project.store.node(row.id)
			expect(now).toEqual(row)
		}
		expect(await textOf(project, first)).toBe(beforeText)
		const one = top[2]
		expect(project.store.children(one?.id ?? null).map((r) => r.words)).toEqual([1, 1])
		expect(await textOf(project, project.store.children(top[3]?.id ?? null)[0]?.id as string)).toBe(
			'c',
		)
		// Stored too.
		const stored = await client.loadTree()
		expect(stored.filter((r) => r.kind === 'scene')).toHaveLength(1 + 1 + 1 + 3)
	})

	test('an import sets changed_since_backup', async () => {
		const { project, client } = await memoryProject()
		await client.markBackedUp(await client.exportBackup())
		expect((await client.getMeta()).changedSinceBackup).toBe(false)
		await addToProject(project, outline())
		expect((await client.getMeta()).changedSinceBackup).toBe(true)
	})
})

describe('createFromOutline', () => {
	test('an aborted or failed write leaves no project behind', async () => {
		for (const fail of ['abort', 'write'] as const) {
			const fresh = new MemoryStorageClient()
			if (fail === 'write') {
				fresh.createNodes = () => Promise.reject(new Error('disk full'))
			}
			const controller = new AbortController()
			if (fail === 'abort') controller.abort()
			await expect(
				createFromOutline('Book', 'sv', outline(), {
					signal: controller.signal,
					open: {
						storage: fresh,
						lifecycle: { onHidden: () => () => {}, beforeReload: () => () => {} },
					},
				}),
			).rejects.toThrow()
			// Nothing of the outline was written (the directory removal is the library's, tested there).
			expect(fresh.rows().filter((r) => r.kind === 'folder')).toHaveLength(0)
		}
	})

	test('a new project holds the outline and not the empty first scene', async () => {
		const fresh = new MemoryStorageClient()
		const id = await createFromOutline('Book', 'sv', outline(), {
			open: {
				storage: fresh,
				lifecycle: { onHidden: () => () => {}, beforeReload: () => () => {} },
			},
		})
		expect(id).toMatch(/^[0-9a-f-]{36}$/)
		const rows = fresh.rows()
		expect(
			rows
				.filter((r) => r.trashedAt === null)
				.map((r) => `${r.kind}:${r.title}`)
				.sort(),
		).toEqual(['folder:One', 'folder:Two', 'scene:', 'scene:', 'scene:'])
		const meta = fresh.storedMeta()
		expect(meta?.title).toBe('Book')
		expect(meta?.lang).toBe('sv')
		expect(meta?.changedSinceBackup).toBe(true)
	})
})

test('blockText of a scene break is empty', () => {
	expect(blockText({ kind: 'scenebreak', runs: [] })).toBe('')
})
