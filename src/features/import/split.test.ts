import { describe, expect, test } from 'bun:test'
import { blockText, type ImportBlock } from './blocks'
import { isChapterLine, isSceneBreak, split, wordsIn } from './split'

const p = (text: string): ImportBlock => ({ kind: 'paragraph', runs: [{ text }] })
const h = (text: string, level: ImportBlock['level'] = 1): ImportBlock => ({
	kind: 'heading',
	level,
	runs: [{ text }],
})
const pagebreak: ImportBlock = { kind: 'pagebreak', runs: [] }
const none = new Set<number>()
const SPLIT = { sceneBreaks: 'split', removed: none } as const

/** Three "Heading 1" chapters with two `***` lines each. */
const threeChapters = (): ImportBlock[] =>
	[1, 2, 3].flatMap((n) => [
		h(`Chapter ${n}`),
		p(`one ${n}`),
		p('***'),
		p(`two ${n}`),
		p('***'),
		p(`three ${n}`),
	])

const texts = (blocks: ImportBlock[]) => blocks.map(blockText)

describe('split', () => {
	test('1: three Heading 1 chapters with two *** lines each are three chapters of three scenes', () => {
		const outline = split(threeChapters(), 'novel.docx', SPLIT)
		expect(outline.flat).toBe(false)
		expect(outline.chapters.map((c) => c.title)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3'])
		expect(outline.chapters.map((c) => c.scenes.length)).toEqual([3, 3, 3])
		const all = outline.chapters.flatMap((c) => c.scenes.flatMap((s) => texts(s.blocks)))
		expect(all).not.toContain('***')
		expect(all).toHaveLength(9)
		expect(texts(outline.chapters[1]?.scenes[2]?.blocks ?? [])).toEqual(['three 2'])
	})

	test('2: with sceneBreaks keep, each chapter is one scene holding two scene-break nodes', () => {
		const outline = split(threeChapters(), 'novel.docx', { sceneBreaks: 'keep', removed: none })
		expect(outline.chapters.map((c) => c.scenes.length)).toEqual([1, 1, 1])
		for (const chapter of outline.chapters) {
			const blocks = chapter.scenes[0]?.blocks ?? []
			expect(blocks.filter((b) => b.kind === 'scenebreak')).toHaveLength(2)
			expect(blocks.map((b) => b.kind)).toEqual([
				'paragraph',
				'scenebreak',
				'paragraph',
				'scenebreak',
				'paragraph',
			])
		}
	})

	test('3: chapter lines', () => {
		for (const line of [
			'Chapter Twelve',
			'CHAPTER 3',
			'Part IV',
			'chapter 7: The Road',
			'Chapter Twenty-One',
		]) {
			expect(isChapterLine(p(line))).toBe(true)
		}
		const sentence = 'Chapter and verse were quoted at length in the report that followed'
		expect(isChapterLine(p(sentence))).toBe(false)
		expect(isChapterLine(p('Chapter dim'))).toBe(false)
		expect(isChapterLine(p(`Chapter 1 ${'x'.repeat(60)}`))).toBe(false)
		expect(isChapterLine(h('Chapter 1'))).toBe(false) // a heading is a boundary by its level
		const outline = split([p('Chapter Twelve'), p('text'), p('Part IV'), p('more')], 'a.txt', SPLIT)
		expect(outline.chapters.map((c) => c.title)).toEqual(['Chapter Twelve', 'Part IV'])
	})

	test('4: no headings, page breaks or chapter lines, four # lines: five top-level scenes', () => {
		const blocks = [p('a'), p('#'), p('b'), p('#'), p('c'), p('#'), p('d'), p('#'), p('e')]
		const outline = split(blocks, 'story.txt', SPLIT)
		expect(outline.flat).toBe(true)
		expect(outline.chapters).toHaveLength(1)
		expect(outline.chapters[0]?.scenes).toHaveLength(5)
		expect(outline.chapters[0]?.title).toBe('story')
	})

	test('5: removing a boundary merges the two items and keeps all text in order', () => {
		const blocks = threeChapters()
		const before = split(blocks, 'n.docx', SPLIT)
		// A scene boundary: the scene joins the one before it.
		const sceneBoundary = before.chapters[0]?.scenes[1]?.boundary as number
		const merged = split(blocks, 'n.docx', {
			sceneBreaks: 'split',
			removed: new Set([sceneBoundary]),
		})
		expect(merged.chapters[0]?.scenes).toHaveLength(2)
		expect(texts(merged.chapters[0]?.scenes[0]?.blocks ?? [])).toEqual(['one 1', 'two 1'])
		// A chapter boundary: the chapter's text follows the previous chapter's last scene, its
		// other scenes stay scenes, and its title stays in the text.
		const chapterBoundary = before.chapters[1]?.boundary as number
		const joined = split(blocks, 'n.docx', {
			sceneBreaks: 'split',
			removed: new Set([chapterBoundary]),
		})
		expect(joined.chapters.map((c) => c.title)).toEqual(['Chapter 1', 'Chapter 3'])
		expect(joined.chapters[0]?.scenes).toHaveLength(5)
		expect(texts(joined.chapters[0]?.scenes[2]?.blocks ?? [])).toEqual([
			'three 1',
			'Chapter 2',
			'one 2',
		])
		const flatten = (o: ReturnType<typeof split>) =>
			o.chapters.flatMap((c) => c.scenes.flatMap((s) => texts(s.blocks)))
		const order = (o: ReturnType<typeof split>) =>
			flatten(o).filter((t) => !t.startsWith('Chapter'))
		expect(order(joined)).toEqual(order(before))
	})

	test('every boundary index is a block index, whatever the scene-break setting', () => {
		const blocks = threeChapters()
		const a = split(blocks, 'n.docx', SPLIT)
		const b = split(blocks, 'n.docx', { sceneBreaks: 'keep', removed: new Set([4]) })
		expect(a.chapters[1]?.boundary).toBe(6)
		expect(b.chapters[1]?.boundary).toBe(6)
		for (const chapter of a.chapters) {
			for (const scene of chapter.scenes.slice(1)) {
				expect(blocks[scene.boundary as number]?.runs[0]?.text).toBe('***')
			}
		}
	})

	test('only the highest heading level that occurs starts a chapter', () => {
		const blocks = [h('Book', 2), p('x'), h('Sub', 3), p('y'), h('Next', 2), p('z')]
		const outline = split(blocks, 'b.md', SPLIT)
		expect(outline.chapters.map((c) => c.title)).toEqual(['Book', 'Next'])
		expect(blockText(outline.chapters[0]?.scenes[0]?.blocks[1] as ImportBlock)).toBe('Sub')
		expect(outline.chapters[0]?.scenes[0]?.blocks[1]?.kind).toBe('heading')
	})

	test('a paragraph after a page break starts a chapter, titled Chapter n', () => {
		const blocks = [p('a'), pagebreak, p('b'), pagebreak, pagebreak, p('c'), p('d')]
		const outline = split(blocks, 'x.docx', SPLIT)
		expect(outline.chapters.map((c) => c.title)).toEqual(['x', 'Chapter 1', 'Chapter 2'])
		expect(texts(outline.chapters[2]?.scenes[0]?.blocks ?? [])).toEqual(['c', 'd'])
	})

	test('a page break after a chapter title does not start a second chapter', () => {
		const blocks = [h('One'), pagebreak, p('text'), pagebreak, h('Two'), p('more')]
		const outline = split(blocks, 'x.docx', SPLIT)
		expect(outline.chapters.map((c) => c.title)).toEqual(['One', 'Two'])
		expect(texts(outline.chapters[0]?.scenes[0]?.blocks ?? [])).toEqual(['text'])
	})

	test('text before the first chapter is a chapter titled with the file name', () => {
		const outline = split([p('front'), h('One'), p('a')], 'My Book.docx', SPLIT)
		expect(outline.flat).toBe(false)
		expect(outline.chapters.map((c) => c.title)).toEqual(['My Book', 'One'])
		expect(outline.chapters[0]?.boundary).toBeUndefined()
		expect(outline.chapters[1]?.boundary).toBe(1)
	})

	test('scene-break lines: only listed forms, and a centred short line without letters', () => {
		for (const line of ['#', '***', '* * *', '---', '###', '  ***  '])
			expect(isSceneBreak(p(line))).toBe(true)
		for (const line of ['##', '****', '* *', 'x', '***x']) expect(isSceneBreak(p(line))).toBe(false)
		const centred = (text: string): ImportBlock => ({ ...p(text), centred: true })
		expect(isSceneBreak(centred('~'))).toBe(true)
		expect(isSceneBreak(centred('• • •'))).toBe(true)
		expect(isSceneBreak(centred('ab'))).toBe(false)
		expect(isSceneBreak(centred('123456'))).toBe(false)
		expect(isSceneBreak(p('~'))).toBe(false)
		expect(isSceneBreak(h('#'))).toBe(false)
	})

	test('leading, doubled and trailing scene breaks make no empty scenes', () => {
		const outline = split([h('One'), p('#'), p('a'), p('#'), p('#'), p('b'), p('#')], 'x.md', SPLIT)
		expect(outline.chapters[0]?.scenes.map((s) => texts(s.blocks))).toEqual([['a'], ['b']])
	})

	test('an empty document has no chapters', () => {
		expect(split([], 'x.txt', SPLIT)).toEqual({ chapters: [], flat: true })
	})

	test('wordsIn counts the words of blocks', () => {
		expect(wordsIn([p('one two'), h('three')])).toBe(3)
	})

	test('removing every boundary leaves the text in one scene, in order', () => {
		const blocks = [h('A'), p('1'), p('#'), p('2'), h('B'), p('3')]
		const first = split(blocks, 'x', SPLIT)
		const removed = new Set(
			first.chapters
				.flatMap((c) => [c.boundary, ...c.scenes.map((s) => s.boundary)])
				.filter((n) => n !== undefined),
		)
		const outline = split(blocks, 'x', { sceneBreaks: 'split', removed })
		expect(outline.chapters).toHaveLength(1)
		expect(outline.chapters[0]?.scenes).toHaveLength(1)
		expect(texts(outline.chapters[0]?.scenes[0]?.blocks ?? [])).toEqual(['1', '2', 'B', '3'])
	})
})
