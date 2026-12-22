// Blocks to chapters and scenes (docs/specs/15-import.md, "Splitting rules"; docs/PLAN.md section
// 8). Pure: the preview calls it again on every change.
import { blockText, type ImportBlock } from './blocks'

export interface SplitOptions {
	sceneBreaks: 'split' | 'keep'
	/** Indices (into the blocks) of the boundaries the writer removed. */
	removed: ReadonlySet<number>
}

export interface OutlineScene {
	title: string
	blocks: ImportBlock[]
	/** The index of the block that starts this scene (the scene-break line); absent for the first
	 * scene of a chapter. */
	boundary?: number
}

export interface OutlineChapter {
	title: string
	scenes: OutlineScene[]
	/** The index of the block that starts this chapter; absent for the first chapter, unless text
	 * comes before it. */
	boundary?: number
}

export interface Outline {
	chapters: OutlineChapter[]
	/** No chapter boundary was found: the scenes of the one chapter are top-level, with no folder. */
	flat: boolean
}

const NUMBER_WORDS =
	'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth'
const ROMAN = '(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})'
const CHAPTER_LINE = new RegExp(
	`^(?:chapter|part)\\s+(?:\\d+|${ROMAN}|(?:${NUMBER_WORDS})(?:[-\\s](?:${NUMBER_WORDS}))*)(?![\\p{L}\\p{N}])`,
	'iu',
)
const SCENE_BREAK = /^(?:#|\*\*\*|\* \* \*|---|###)$/
const LETTER = /\p{L}/u

export function isChapterLine(block: ImportBlock): boolean {
	if (block.kind !== 'paragraph') return false
	const text = blockText(block).trim()
	return text.length <= 60 && CHAPTER_LINE.test(text)
}

export function isSceneBreak(block: ImportBlock): boolean {
	if (block.kind !== 'paragraph') return false
	const text = blockText(block).trim()
	if (SCENE_BREAK.test(text)) return true
	return block.centred === true && text.length > 0 && text.length <= 5 && !LETTER.test(text)
}

export function wordsIn(blocks: readonly ImportBlock[]): number {
	let words = 0
	for (const block of blocks) words += blockText(block).match(/\S+/g)?.length ?? 0
	return words
}

interface Draft {
	title: string | null
	preamble: boolean
	boundary?: number
	scenes: OutlineScene[]
}

export function split(blocks: ImportBlock[], fileName: string, options: SplitOptions): Outline {
	const base = fileName.replace(/\.[^./\\]+$/, '') || fileName
	let top: number | null = null
	for (const block of blocks) {
		if (block.kind === 'heading' && (top === null || (block.level ?? 1) < top))
			top = block.level ?? 1
	}

	const drafts: Draft[] = []
	let current: Draft | null = null
	let afterBreak = false
	let pendingScene: number | null = null
	/** The chapter began with a title and has no text yet. */
	let titleOnly = false

	const scene = (): OutlineScene => {
		const draft = current as Draft
		return draft.scenes[draft.scenes.length - 1] as OutlineScene
	}
	const ensure = (): Draft => {
		if (!current) {
			current = { title: null, preamble: true, scenes: [{ title: '', blocks: [] }] }
			drafts.push(current)
		}
		return current
	}

	blocks.forEach((block, index) => {
		if (block.kind === 'pagebreak') {
			afterBreak = true
			return
		}
		const titled = (block.kind === 'heading' && (block.level ?? 1) === top) || isChapterLine(block)
		const paged = afterBreak && !(current && titleOnly)
		afterBreak = false
		const starts = (titled || paged) && !(current && options.removed.has(index))
		if (starts) {
			pendingScene = null
			const boundary = current ? index : undefined
			current = {
				title: titled ? blockText(block).trim() : null,
				preamble: false,
				scenes: [{ title: '', blocks: titled ? [] : [block] }],
			}
			if (boundary !== undefined) current.boundary = boundary
			drafts.push(current)
			titleOnly = titled
			return
		}
		if (titled) {
			// A boundary the writer removed: the title stays in the text.
			titleOnly = false
		}
		if (isSceneBreak(block) && !titled) {
			if (options.sceneBreaks === 'keep') {
				ensure()
				scene().blocks.push({ kind: 'scenebreak', runs: [] })
				titleOnly = false
			} else if (current && scene().blocks.length > 0 && pendingScene === null) {
				if (!options.removed.has(index)) pendingScene = index
			}
			return
		}
		const draft = ensure()
		if (pendingScene !== null) {
			draft.scenes.push({ title: '', blocks: [], boundary: pendingScene })
			pendingScene = null
		}
		scene().blocks.push(block)
		titleOnly = false
	})

	if (drafts.length === 0) return { chapters: [], flat: true }
	const flat = drafts.length === 1 && (drafts[0] as Draft).preamble
	let number = 0
	const chapters: OutlineChapter[] = drafts.map((draft) => {
		if (!draft.preamble) number++
		const title = draft.title ?? (draft.preamble ? base : `Chapter ${number}`)
		const chapter: OutlineChapter = { title, scenes: draft.scenes }
		if (draft.boundary !== undefined) chapter.boundary = draft.boundary
		return chapter
	})
	return { chapters, flat }
}
