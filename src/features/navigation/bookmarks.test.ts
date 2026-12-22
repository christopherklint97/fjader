// Criteria 4 to 6 of docs/specs/10-navigation.md, over the memory client.
import { describe, expect, test } from 'bun:test'
import { memoryProject, setText } from '../../project/test-helpers'
import {
	caretHasBookmark,
	excerptAt,
	goToBookmark,
	loadEntries,
	paragraphRange,
	renameBookmark,
	toggleBookmark,
} from './bookmarks'

describe('paragraphRange', () => {
	const text = 'One two\n\nThree four five'
	test('finds the paragraph around an offset', () => {
		expect(paragraphRange(text, 0)).toEqual({ start: 0, end: 7 })
		expect(paragraphRange(text, 7)).toEqual({ start: 0, end: 7 }) // on the line break
		expect(paragraphRange(text, 8)).toEqual({ start: 8, end: 8 }) // the empty paragraph
		expect(paragraphRange(text, 12)).toEqual({ start: 9, end: text.length })
		expect(paragraphRange(text, 999)).toEqual({ start: 9, end: text.length })
		expect(paragraphRange('', 0)).toEqual({ start: 0, end: 0 })
	})

	test('excerptAt takes the first words, with an ellipsis when it cuts', () => {
		expect(excerptAt('Short one\nx', 0)).toBe('Short one')
		expect(excerptAt('a b c d e f g h i j', 0)).toBe('a b c d e f g h…')
		expect(excerptAt('a\n\nb', 2)).toBe('')
	})
})

async function withText(...paragraphs: string[]) {
	const { client, project, first } = await memoryProject()
	await setText(project, first, ...paragraphs)
	return { client, project, first }
}

describe('toggleBookmark', () => {
	test('4: adds a bookmark at the start of the caret paragraph; going there lands on it', async () => {
		const { project, first } = await withText('First paragraph.', 'Second paragraph here.')
		project.navigator.report('pane', { sceneId: first, offset: 22 })
		expect(await toggleBookmark(project)).toBe('added')
		const [mark] = await project.storage.listBookmarks()
		expect(mark).toMatchObject({ sceneId: first, offset: 17, label: '' })
		const went: unknown[] = []
		project.navigator.onGo((pos) => went.push(pos))
		goToBookmark(project, mark as NonNullable<typeof mark>)
		expect(went).toEqual([{ sceneId: first, offset: 17 }])
	})

	test('5: twice in the same paragraph leaves none; any caret in the paragraph removes it', async () => {
		const { project, first } = await withText('First paragraph.', 'Second paragraph here.')
		project.navigator.report('pane', { sceneId: first, offset: 3 })
		expect(await toggleBookmark(project)).toBe('added')
		project.navigator.report('pane', { sceneId: first, offset: 10 })
		expect(await toggleBookmark(project)).toBe('removed')
		expect(await project.storage.listBookmarks()).toEqual([])
		// A different paragraph is its own bookmark.
		expect(await toggleBookmark(project)).toBe('added')
		project.navigator.report('pane', { sceneId: first, offset: 20 })
		expect(await toggleBookmark(project)).toBe('added')
		expect((await project.storage.listBookmarks()).map((b) => b.offset)).toEqual([0, 17])
	})

	test('5: two presses without waiting still end with none', async () => {
		const { project, first } = await withText('Only paragraph.')
		project.navigator.report('pane', { sceneId: first, offset: 2 })
		const results = await Promise.all([toggleBookmark(project), toggleBookmark(project)])
		expect(results).toEqual(['added', 'removed'])
		expect(await project.storage.listBookmarks()).toEqual([])
	})

	test('does nothing without a caret in a scene', async () => {
		const { project } = await withText('x')
		const folder = await project.store.createFolder(null, null, 'Part')
		project.navigator.report('pane', { sceneId: folder.id, offset: 0 })
		expect(await toggleBookmark(project)).toBe('none')
	})

	test('caretHasBookmark follows the caret', async () => {
		const { project, first } = await withText('One.', 'Two.')
		project.navigator.report('pane', { sceneId: first, offset: 5 })
		await toggleBookmark(project)
		const marks = await project.storage.listBookmarks()
		expect(await caretHasBookmark(project, marks)).toBe(true)
		project.navigator.report('pane', { sceneId: first, offset: 1 })
		expect(await caretHasBookmark(project, marks)).toBe(false)
	})
})

describe('loadEntries', () => {
	test('6: lists live scenes only, with title and first words; restore lists again', async () => {
		const { project, first } = await withText(
			'The rain came down hard on the roof of the old house.',
		)
		await project.store.update(first, { title: 'Rain' })
		project.navigator.report('pane', { sceneId: first, offset: 1 })
		await toggleBookmark(project)
		const [entry] = await loadEntries(project)
		expect(entry?.sceneTitle).toBe('Rain')
		expect(entry?.excerpt).toBe('The rain came down hard on the roof…')
		const other = await project.store.createScene(null, first)
		await project.store.trash(first)
		expect(await loadEntries(project)).toEqual([])
		await project.store.restore(first)
		expect((await loadEntries(project)).length).toBe(1)
		await project.store.purge([first])
		expect(await loadEntries(project)).toEqual([])
		expect(other.id).not.toBe(first)
	})

	test('a label replaces the excerpt, and renaming is a put with the same id', async () => {
		const { project, first } = await withText('Some words.')
		project.navigator.report('pane', { sceneId: first, offset: 0 })
		await toggleBookmark(project)
		const [mark] = await project.storage.listBookmarks()
		await project.storage.putBookmark({ ...(mark as NonNullable<typeof mark>), label: 'Turn' })
		const entries = await loadEntries(project)
		expect(entries.map((e) => [e.bookmark.label, e.excerpt])).toEqual([['Turn', '']])
		expect(await project.storage.listBookmarks()).toHaveLength(1)
	})
})

describe('renameBookmark', () => {
	test('relabels the stored bookmark; one deleted meanwhile stays deleted', async () => {
		const { project, first } = await withText('Some words.')
		project.navigator.report('pane', { sceneId: first, offset: 0 })
		await toggleBookmark(project)
		const [mark] = await project.storage.listBookmarks()
		const id = (mark as NonNullable<typeof mark>).id
		expect(await renameBookmark(project, id, 'Turn')).toBe(true)
		expect((await project.storage.listBookmarks())[0]?.label).toBe('Turn')
		expect(await renameBookmark(project, id, '')).toBe(true)
		expect((await project.storage.listBookmarks())[0]?.label).toBe('')
		await project.storage.deleteBookmark(id)
		expect(await renameBookmark(project, id, 'Late')).toBe(false)
		expect(await project.storage.listBookmarks()).toEqual([])
	})

	test('a bookmark past the end of a shortened scene is still removed from the last paragraph', async () => {
		const { project, first } = await withText('A long first paragraph of text.')
		await project.storage.putBookmark({
			id: 'far',
			sceneId: first,
			offset: 500,
			label: '',
			createdAt: 1,
		})
		project.navigator.report('pane', { sceneId: first, offset: 3 })
		expect(await toggleBookmark(project)).toBe('removed')
		expect(await project.storage.listBookmarks()).toEqual([])
	})
})
