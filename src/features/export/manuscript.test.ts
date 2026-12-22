import { describe, expect, test } from 'bun:test'
import { stateFromDoc } from '../../model/convert'
import { prose } from '../../model/prose'
import type { NodeRow } from '../../model/types'
import { type ManuscriptSource, readManuscript, roundedWords, wordCountLabel } from './manuscript'

const schema = prose.schema
const docOf = (text: string) =>
	schema.node('doc', null, [schema.node('paragraph', null, text ? [schema.text(text)] : [])])

let counter = 0
function row(
	kind: 'folder' | 'scene',
	parentId: string | null,
	title: string,
	extra: Partial<NodeRow> = {},
): NodeRow {
	counter++
	return {
		id: `n${counter}`,
		parentId,
		ord: String(counter).padStart(4, '0'),
		kind,
		title,
		synopsis: 'not exported',
		status: 'none',
		labels: [],
		words: 0,
		chars: 0,
		blocks: 0,
		createdAt: 0,
		updatedAt: 0,
		trashedAt: null,
		...extra,
	}
}

function source(rows: NodeRow[], texts: Record<string, string>) {
	const opened: string[][] = []
	const src: ManuscriptSource = {
		profile: prose,
		storage: {
			async openDocs(ids) {
				opened.push([...ids])
				return ids.map((sceneId) => ({
					sceneId,
					state: stateFromDoc(docOf(texts[sceneId] ?? '')),
					updates: [],
					lastSeq: 0,
				}))
			},
		},
		store: {
			meta: () => {
				throw new Error('not needed')
			},
			children: (parentId) => rows.filter((r) => r.parentId === parentId && r.trashedAt === null),
		},
	}
	return { src, opened }
}

const flat = (m: Awaited<ReturnType<typeof readManuscript>>) =>
	m.parts.flatMap((p) =>
		p.chapters.flatMap((c) => c.scenes.map((s) => s.content?.[0]?.content?.[0]?.text)),
	)

describe('readManuscript', () => {
	test('a project with no folders is a story with one untitled chapter, in order', async () => {
		const a = row('scene', null, 'A')
		const b = row('scene', null, 'B')
		const { src } = source([a, b], { [a.id]: 'one two', [b.id]: 'three' })
		const progress: [number, number][] = []
		const m = await readManuscript(src, (d, t) => progress.push([d, t]))
		expect(m.kind).toBe('story')
		expect(m.parts).toHaveLength(1)
		expect(m.parts[0]?.chapters).toHaveLength(1)
		expect(m.parts[0]?.chapters[0]?.title).toBe('')
		expect(flat(m)).toEqual(['one two', 'three'])
		expect(m.words).toBe(3)
		expect(progress.at(-1)).toEqual([2, 2])
	})

	test('trashed scenes and folders are not read', async () => {
		const a = row('scene', null, 'A')
		const t = row('scene', null, 'T', { trashedAt: 5 })
		const f = row('folder', null, 'F', { trashedAt: 5 })
		const inF = row('scene', f.id, 'in trash folder')
		const { src, opened } = source([a, t, f, inF], {
			[a.id]: 'kept',
			[t.id]: 'secret',
			[inF.id]: 'secret too',
		})
		const m = await readManuscript(src, () => {})
		expect(JSON.stringify(m)).not.toContain('secret')
		expect(opened.flat()).toEqual([a.id])
	})

	test('a novel: chapter folders, a part folder, and scenes beside chapters', async () => {
		const c1 = row('folder', null, 'Chapter 1')
		const s1 = row('scene', c1.id, 's1')
		const part = row('folder', null, 'Part Two')
		const lead = row('scene', part.id, 'lead')
		const c2 = row('folder', part.id, 'Chapter 2')
		const s2 = row('scene', c2.id, 's2')
		const rows = [c1, s1, part, lead, c2, s2]
		const { src } = source(rows, { [s1.id]: 'first', [lead.id]: 'lead in', [s2.id]: 'second' })
		const m = await readManuscript(src, () => {})
		expect(m.kind).toBe('novel')
		expect(m.parts.map((p) => p.title)).toEqual(['', 'Part Two'])
		expect(m.parts[0]?.chapters.map((c) => c.title)).toEqual(['Chapter 1'])
		expect(m.parts[1]?.chapters.map((c) => c.title)).toEqual(['', 'Chapter 2'])
		expect(flat(m)).toEqual(['first', 'lead in', 'second'])
	})

	test('deeper trees: chapters below a part keep their own title; empty folders are ignored', async () => {
		const book = row('folder', null, 'Book')
		const part = row('folder', book.id, 'Part 1')
		const ch1 = row('folder', part.id, 'Ch 1')
		const ch2 = row('folder', part.id, 'Ch 2')
		const a = row('scene', ch1.id, 'a')
		const b = row('scene', ch2.id, 'b')
		const notes = row('folder', ch2.id, 'Notes') // empty
		const unused = row('folder', null, 'Unused') // empty
		const rows = [book, part, ch1, ch2, a, b, notes, unused]
		const { src } = source(rows, { [a.id]: 'alpha', [b.id]: 'beta' })
		const m = await readManuscript(src, () => {})
		expect(m.kind).toBe('novel')
		expect(m.parts.map((p) => p.title)).toEqual(['Part 1'].map((t) => t))
		expect(m.parts.flatMap((p) => p.chapters.map((c) => c.title))).toEqual(['Ch 1', 'Ch 2'])
		expect(flat(m)).toEqual(['alpha', 'beta'])
	})

	test('a project whose folders are all empty is still a story', async () => {
		const a = row('scene', null, 'A')
		const empty = row('folder', null, 'Empty')
		const { src } = source([a, empty], { [a.id]: 'only' })
		expect((await readManuscript(src, () => {})).kind).toBe('story')
	})

	test('a trashed scene never reaches the file', async () => {
		const a = row('scene', null, 'A')
		const t = row('scene', null, 'T', { trashedAt: 9 })
		const { src } = source([a, t], { [a.id]: 'kept text', [t.id]: 'hidden text' })
		const m = await readManuscript(src, () => {})
		const { buildDocx } = await import('./shunn')
		const JSZip = (await import('jszip')).default
		const zip = await JSZip.loadAsync(
			await buildDocx({
				manuscript: m,
				info: {
					byline: '',
					contact: '',
					surname: '',
					titleKeyword: '',
					font: 'modern',
					endMark: false,
				},
				title: 'T',
				lang: 'en',
			}),
		)
		const xml = (await zip.file('word/document.xml')?.async('string')) ?? ''
		expect(xml).toContain('kept text')
		expect(xml).not.toContain('hidden text')
	})

	test('an aborted read stops', async () => {
		const rows = Array.from({ length: 120 }, (_, i) => row('scene', null, `s${i}`))
		const { src } = source(rows, {})
		const controller = new AbortController()
		const read = readManuscript(
			src,
			(done) => done >= 50 && controller.abort(new Error('stop')),
			controller.signal,
		)
		await expect(read).rejects.toThrow('stop')
	})

	test('scenes are read in groups of 50', async () => {
		const rows = Array.from({ length: 120 }, (_, i) => row('scene', null, `s${i}`))
		const { src, opened } = source(rows, {})
		await readManuscript(src, () => {})
		expect(opened.map((g) => g.length)).toEqual([50, 50, 20])
	})
})

describe('word count', () => {
	test('rounds to the nearest 100, half up', () => {
		expect(roundedWords(2449)).toBe(2400)
		expect(roundedWords(2450)).toBe(2500)
		expect(roundedWords(30)).toBe(100)
		expect(roundedWords(0)).toBe(0)
		expect(wordCountLabel(2449)).toBe('about 2,400 words')
		expect(wordCountLabel(2450)).toBe('about 2,500 words')
	})
})
