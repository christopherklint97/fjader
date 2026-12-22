import { describe, expect, test } from 'bun:test'
import { GEN_1, random } from '../model/test-docs'
import { childrenOf, manuscriptOrder } from '../model/tree'
import type { NodeId, NodeRow } from '../model/types'
import { STATS_INTERVAL_MS } from './store'
import { memoryProject, paragraphs, setText, textOf, tick, typeAtEnd } from './test-helpers'
import type { ProjectStore } from './types'

function sameTree(store: ProjectStore, stored: NodeRow[]) {
	const parents: (NodeId | null)[] = [
		null,
		...stored.filter((r) => r.kind === 'folder').map((r) => r.id),
	]
	for (const parent of parents) {
		expect(store.children(parent).map((r) => r.id)).toEqual(
			childrenOf(stored, parent).map((r) => r.id),
		)
	}
	expect([...store.manuscript()]).toEqual(manuscriptOrder(stored))
	const ids = (rows: Iterable<NodeRow>) => [...rows].map((r) => r.id).sort()
	expect(ids(stored)).toEqual(
		ids([...parents.flatMap((p) => store.children(p)), ...store.trashed()].filter(Boolean)),
	)
}

describe('tree operations', () => {
	test('after 500 random operations, children and manuscript equal those of the stored rows', async () => {
		const { client, project } = await memoryProject()
		const store = project.store
		const rnd = random(42)
		const pick = <T>(items: readonly T[]): T | undefined => items[Math.floor(rnd() * items.length)]
		const all = () =>
			[...store.children(null), ...store.trashed()].flatMap(function walk(r): NodeRow[] {
				return [r, ...store.children(r.id).flatMap(walk)]
			})
		const folders = () => all().filter((r) => r.kind === 'folder' && r.trashedAt === null)
		const parentChoice = () => (rnd() < 0.3 ? null : (pick(folders())?.id ?? null))
		const afterChoice = (parentId: NodeId | null) =>
			rnd() < 0.3 ? null : (pick(store.children(parentId))?.id ?? null)

		for (let i = 0; i < 500; i++) {
			const r = rnd()
			const node = pick(all())
			try {
				if (r < 0.2) {
					const parent = parentChoice()
					await store.createScene(parent, afterChoice(parent), { title: `s${i}` })
				} else if (r < 0.32) {
					const parent = parentChoice()
					await store.createFolder(parent, afterChoice(parent), `f${i}`)
				} else if (r < 0.42 && node) {
					await store.update(node.id, { title: `t${i}`, status: 'draft', labels: ['x'] })
				} else if (r < 0.7 && node) {
					const parent = parentChoice()
					await store.move(node.id, parent, afterChoice(parent))
				} else if (r < 0.82 && node) {
					await store.trash(node.id)
				} else if (r < 0.92) {
					const trashed = pick(store.trashed())
					if (trashed) await store.restore(trashed.id)
				} else if (node) {
					await store.purge([node.id])
				}
			} catch (error) {
				// Invalid requests (a folder into itself, after a node of another parent) are refused
				// before anything changes.
				expect((error as { code?: string }).code).toBe('invalid')
			}
			sameTree(store, client.rows())
		}
		expect(client.rows().length).toBeGreaterThan(20)
	})

	test('a storage rejection during move leaves the store equal to storage', async () => {
		const { client, project, first } = await memoryProject()
		const store = project.store
		const folder = await store.createFolder(null, first, 'Chapter')
		client.failNext('moveNode')
		const move = store.move(first, folder.id, null)
		// Memory changes first.
		expect(store.children(folder.id).map((r) => r.id)).toEqual([first])
		await expect(move).rejects.toMatchObject({ code: 'io' })
		sameTree(store, client.rows())
		expect(store.node(first)?.parentId).toBeNull()
	})

	test('move refuses a folder into itself or its descendants', async () => {
		const { project } = await memoryProject()
		const store = project.store
		const a = await store.createFolder(null, null, 'A')
		const b = await store.createFolder(a.id, null, 'B')
		await expect(store.move(a.id, a.id, null)).rejects.toMatchObject({ code: 'invalid' })
		await expect(store.move(a.id, b.id, null)).rejects.toMatchObject({ code: 'invalid' })
		expect(store.node(a.id)?.parentId).toBeNull()
	})

	test('createScene places the scene after the given sibling, or first', async () => {
		const { project, first } = await memoryProject()
		const store = project.store
		const second = await store.createScene(null, first)
		const zeroth = await store.createScene(null, null)
		const between = await store.createScene(null, first)
		expect([...store.manuscript()]).toEqual([zeroth.id, first, between.id, second.id])
	})

	test('manuscript() returns the same array until version() changes', async () => {
		const { project, first } = await memoryProject()
		const store = project.store
		const a = store.manuscript()
		const v = store.version()
		expect(store.manuscript()).toBe(a)
		expect(store.children(null)).toBe(store.children(null))
		await store.createScene(null, first)
		expect(store.version()).not.toBe(v)
		expect(store.manuscript()).not.toBe(a)
		expect(store.manuscript().length).toBe(2)
	})

	test('purge drops the scenes below a folder and calls purgeNodes', async () => {
		const { client, project } = await memoryProject()
		const store = project.store
		const folder = await store.createFolder(null, null, 'Part')
		const inner = await store.createScene(folder.id, null)
		await typeAtEnd(project, inner.id, 'held')
		await store.purge([folder.id])
		expect(store.node(inner.id)).toBeUndefined()
		expect(project.scenes.has(inner.id)).toBe(false)
		expect(client.rows().some((r) => r.id === inner.id)).toBe(false)
	})

	test('importNodes adds rows and documents in one call', async () => {
		const { client, project } = await memoryProject()
		const now = Date.now()
		const row: NodeRow = {
			id: crypto.randomUUID(),
			parentId: null,
			ord: 'b0',
			kind: 'scene',
			title: 'Imported',
			synopsis: '',
			status: 'none',
			labels: [],
			words: 2,
			chars: 9,
			blocks: 1,
			createdAt: now,
			updatedAt: now,
			trashedAt: null,
		}
		await project.store.importNodes([row])
		expect(project.store.node(row.id)?.title).toBe('Imported')
		expect(client.calls.get('createNodes')).toBe(1)
		sameTree(project.store, client.rows())
	})
})

describe('split and merge', () => {
	test('splitScene in the middle of a paragraph yields two scenes whose texts join to the original', async () => {
		const { project, first } = await memoryProject()
		await setText(project, first, 'One two', 'Hello world', 'Three')
		const original = await textOf(project, first)
		const at = original.indexOf('world') - 1
		const created = await project.store.splitScene({ sceneId: first, offset: at })
		const a = await textOf(project, first)
		const b = await textOf(project, created)
		expect(a).toBe('One two\nHello')
		expect(b).toBe(' world\nThree')
		expect(a + b).toBe(original)
		expect([...project.store.manuscript()]).toEqual([first, created])
	})

	test('when storage rejects the new scene, the original is unchanged', async () => {
		const { client, project, first } = await memoryProject()
		await setText(project, first, 'Hello world')
		client.failNext('createNodes')
		await expect(project.store.splitScene({ sceneId: first, offset: 5 })).rejects.toMatchObject({
			code: 'io',
		})
		expect(await textOf(project, first)).toBe('Hello world')
		expect([...project.store.manuscript()]).toEqual([first])
	})

	test('a split inside a block quote moves to the block boundary before the paragraph', async () => {
		const { project, first } = await memoryProject()
		const schema = project.profile.schema
		const p = (text: string) => schema.node('paragraph', null, [schema.text(text)])
		const doc = schema.node('doc', null, [
			p('Before'),
			schema.node('blockquote', null, [p('Quote one'), p('Quote two')]),
		])
		const scene = await project.store.createScene(null, first, { doc })
		// Inside "Quote two": the cut moves to the start of that paragraph.
		const created = await project.store.splitScene({ sceneId: scene.id, offset: 22 })
		expect(await textOf(project, scene.id)).toBe('Before\nQuote one')
		expect(await textOf(project, created)).toBe('Quote two')
		// Inside "Quote one", the first paragraph: the cut moves before the block quote.
		const again = await project.store.splitScene({ sceneId: scene.id, offset: 10 })
		expect(await textOf(project, scene.id)).toBe('Before')
		expect(await textOf(project, again)).toBe('Quote one')
	})

	test('mergeWithPrevious yields one scene with both texts in order, marks intact, and trashes the other', async () => {
		const { project, first } = await memoryProject()
		const schema = project.profile.schema
		await setText(project, first, 'First scene')
		const doc = schema.node('doc', null, [
			schema.node('paragraph', null, [
				schema.text('Second ', [schema.mark('em')]),
				schema.text('scene', [schema.mark('provenance', { origin: 'ai', gen: GEN_1 })]),
			]),
		])
		const second = await project.store.createScene(null, first, { doc })
		await project.store.mergeWithPrevious(second.id)
		expect(await textOf(project, first)).toBe('First scene\nSecond scene')
		const merged = await project.scenes.acquire(first)
		const xml = merged.body.toString()
		project.scenes.release(first)
		expect(xml).toContain('<em>Second </em>')
		expect(xml).toContain('provenance')
		expect([...project.store.manuscript()]).toEqual([first])
		expect(project.store.trashed().map((r) => r.id)).toEqual([second.id])
	})

	test('text typed in the merged scene during the flush is kept: the scene is not emptied or trashed', async () => {
		const { client, project, first } = await memoryProject()
		await setText(project, first, 'First')
		const second = await project.store.createScene(null, first)
		await setText(project, second.id, 'Second')
		const flush = client.flush.bind(client)
		let typed = false
		client.flush = async () => {
			if (!typed) {
				typed = true
				await typeAtEnd(project, second.id, ' more')
			}
			return flush()
		}
		await expect(project.store.mergeWithPrevious(second.id)).rejects.toMatchObject({ code: 'io' })
		expect(await textOf(project, first)).toBe('First\nSecond')
		expect(await textOf(project, second.id)).toBe('Second more')
		expect([...project.store.manuscript()]).toEqual([first, second.id])
		expect(project.undo.canUndo()).toBe(false)
	})

	test('mergeWithPrevious of the first scene is refused', async () => {
		const { project, first } = await memoryProject()
		await expect(project.store.mergeWithPrevious(first)).rejects.toMatchObject({ code: 'invalid' })
	})
})

describe('statistics', () => {
	test('a loaded scene has live statistics, recomputed at most every 250 ms', async () => {
		const { project, first } = await memoryProject()
		await typeAtEnd(project, first, 'one two')
		expect(project.store.stats(first).words).toBe(2)
		expect(project.store.totalWords()).toBe(2)
		await typeAtEnd(project, first, ' three')
		// Within the interval the figure is not recomputed yet.
		expect(project.store.stats(first).words).toBe(2)
		await tick(STATS_INTERVAL_MS + 20)
		expect(project.store.stats(first).words).toBe(3)
		expect(project.store.totalWords()).toBe(3)
	})

	test('a change within the interval is counted when the scene is stored and unloaded before it ends', async () => {
		const { project, first } = await memoryProject()
		const words = (prefix: string, n: number) =>
			Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ')
		await setText(project, first, words('a', 50))
		await tick(STATS_INTERVAL_MS + 20)
		const second = await project.store.createScene(null, first, {
			doc: paragraphs(words('b', 40)),
		})
		expect(project.store.totalWords()).toBe(90)
		// An edit starts the interval; the merge within it changes the scene again, is stored (its
		// figures arrive while the scene is still loaded), and the scene is unloaded.
		await typeAtEnd(project, first, ' c')
		await project.store.mergeWithPrevious(second.id)
		expect(project.scenes.liveStats(first)).toBeUndefined()
		await tick(STATS_INTERVAL_MS + 20)
		expect(project.store.stats(first).words).toBe(91)
		expect(project.store.totalWords()).toBe(91)
	})

	test('scene-stats events update the cached figures of scenes not in memory', async () => {
		const { client, project } = await memoryProject()
		const scene = await project.store.createScene(null, null, { doc: paragraphs('a b c') })
		expect(project.store.stats(scene.id).words).toBe(3)
		client.emit({ type: 'scene-stats', sceneId: scene.id, words: 7, chars: 20, blocks: 2 })
		expect(project.store.stats(scene.id)).toEqual({ words: 7, chars: 20, blocks: 2 })
	})
})

describe('meta', () => {
	test('setMeta changes memory first and storage after', async () => {
		const { client, project } = await memoryProject()
		const done = project.store.setMeta({ title: 'Renamed' })
		expect(project.store.meta().title).toBe('Renamed')
		await done
		expect(client.storedMeta()?.title).toBe('Renamed')
	})

	test('a rejected setMeta reloads the stored meta', async () => {
		const { client, project } = await memoryProject({ title: 'Kept' })
		client.failNext('setMeta')
		await expect(project.store.setMeta({ title: 'Lost' })).rejects.toBeDefined()
		expect(project.store.meta().title).toBe('Kept')
	})
})
