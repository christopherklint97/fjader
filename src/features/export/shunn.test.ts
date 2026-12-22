import { describe, expect, test } from 'bun:test'
import JSZip from 'jszip'
import type { ManuscriptInfo } from '../../model/types'
import type { Manuscript, PMNodeJSON } from './manuscript'
import { buildDocx, type ExportRequest } from './shunn'

const INFO: ManuscriptInfo = {
	byline: 'Ada Writer',
	contact: 'Ada Writer\n1 Main Street\nada@example.org',
	surname: 'Writer',
	titleKeyword: 'Stars',
	font: 'modern',
	endMark: false,
}

const p = (...content: PMNodeJSON[]): PMNodeJSON => ({ type: 'paragraph', content })
const text = (s: string, ...marks: string[]): PMNodeJSON => ({
	type: 'text',
	text: s,
	...(marks.length ? { marks: marks.map((type) => ({ type, attrs: {} })) } : {}),
})
const scene = (...blocks: PMNodeJSON[]): PMNodeJSON => ({ type: 'doc', content: blocks })

function story(scenes: PMNodeJSON[], words = 2449): Manuscript {
	return { kind: 'story', words, parts: [{ title: '', chapters: [{ title: '', scenes }] }] }
}

async function build(manuscript: Manuscript, info: Partial<ManuscriptInfo> = {}) {
	const req: ExportRequest = {
		manuscript,
		info: { ...INFO, ...info },
		title: 'Stars Fall',
		lang: 'en-GB',
	}
	const zip = await JSZip.loadAsync(await buildDocx(req))
	const read = (name: string) => zip.file(name)?.async('string') ?? Promise.resolve('')
	const names = Object.keys(zip.files)
	return {
		names,
		document: await read('word/document.xml'),
		styles: await read('word/styles.xml'),
		header: await read(names.find((n) => /word\/header\d+\.xml/.test(n) && true) ?? ''),
		read,
		zip,
	}
}

/** The paragraphs of document.xml as raw XML strings. */
const paragraphs = (xml: string) => xml.match(/<w:p>[\s\S]*?<\/w:p>|<w:p\/>/g) ?? []
const textOf = (xml: string) =>
	[...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('')

describe('page setup', () => {
	test('US Letter with 1 inch margins on all sides', async () => {
		const { document } = await build(story([scene(p(text('Hello.')))]))
		expect(document).toMatch(/<w:pgSz[^>]*w:w="12240"/)
		expect(document).toMatch(/<w:pgSz[^>]*w:h="15840"/)
		const mar = document.match(/<w:pgMar[^>]*\/>/)?.[0] ?? ''
		for (const side of ['top', 'right', 'bottom', 'left']) {
			expect(mar).toContain(`w:${side}="1440"`)
		}
	})

	test('body paragraphs: double spacing, 720 first-line indent, left aligned', async () => {
		const { document } = await build(story([scene(p(text('Hello there.')))]))
		const body = paragraphs(document).find((x) => textOf(x) === 'Hello there.') ?? ''
		expect(body).toMatch(/<w:spacing[^>]*w:line="480"/)
		expect(body).toMatch(/<w:spacing[^>]*w:lineRule="exact"/)
		expect(body).toMatch(/<w:spacing[^>]*w:before="0"/)
		expect(body).toMatch(/<w:spacing[^>]*w:after="0"/)
		expect(body).toMatch(/<w:ind[^>]*w:firstLine="720"/)
		expect(body).toMatch(/<w:jc w:val="left"\/>/)
	})

	test('Modern is Times New Roman 12 pt, Classic is Courier New 12 pt', async () => {
		const modern = await build(story([scene(p(text('x')))]))
		expect(modern.styles).toContain('w:ascii="Times New Roman"')
		expect(modern.styles).toMatch(/<w:sz w:val="24"\/>/)
		const classic = await build(story([scene(p(text('x')))]), { font: 'classic' })
		expect(classic.styles).toContain('w:ascii="Courier New"')
		expect(classic.styles).not.toContain('Times New Roman')
		expect(classic.styles).toMatch(/<w:sz w:val="24"\/>/)
	})

	test('the project language is the language of every run', async () => {
		const { document, styles } = await build(story([scene(p(text('x')))]))
		expect(styles).toContain('w:val="en-GB"')
		const runs = document.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? []
		expect(runs.length).toBeGreaterThan(0)
		for (const run of runs) expect(run).toContain('<w:lang w:val="en-GB"/>')
	})
})

describe('header and first page', () => {
	test('no header on the first page; later pages right-aligned surname / keyword / page field', async () => {
		const { document, header, names } = await build(story([scene(p(text('x')))]))
		expect(document).toContain('<w:titlePg/>')
		const refs = document.match(/<w:headerReference[^>]*>/g) ?? []
		expect(refs.some((r) => r.includes('w:type="default"'))).toBe(true)
		expect(refs.some((r) => r.includes('w:type="first"'))).toBe(true)
		const headers = names.filter((n) => /word\/header\d+\.xml/.test(n))
		expect(headers).toHaveLength(2)
		expect(header).toBeTruthy()
	})

	test('the default header holds the text and a PAGE field; the first-page header is empty', async () => {
		const { zip, names } = await build(story([scene(p(text('x')))]))
		const headers = await Promise.all(
			names
				.filter((n) => /word\/header\d+\.xml/.test(n))
				.map(async (n) => (await zip.file(n)?.async('string')) ?? ''),
		)
		const full = headers.find((h) => h.includes('Writer / Stars / ')) ?? ''
		expect(full).toMatch(/<w:jc w:val="right"\/>/)
		expect(full).toContain('PAGE')
		const empty = headers.find((h) => h !== full) ?? ''
		expect(textOf(empty)).toBe('')
	})

	test('word count: 2,449 words is about 2,400, 2,450 is about 2,500', async () => {
		const a = await build(story([scene(p(text('x')))], 2449))
		expect(a.document).toContain('about 2,400 words')
		const b = await build(story([scene(p(text('x')))], 2450))
		expect(b.document).toContain('about 2,500 words')
	})

	test('the first page has contact block, count at the right tab, title and byline', async () => {
		const { document } = await build(story([scene(p(text('x')))]))
		const all = paragraphs(document)
		expect(textOf(all[0] ?? '')).toBe('Ada Writerabout 2,400 words')
		expect(all[0]).toMatch(/<w:tab w:val="right" w:pos="9360"\/>/)
		expect(all[0]).toContain('<w:tab/>') // a tab element, not a tab character
		expect(all[0]).not.toContain('\t')
		const flat = all.map(textOf)
		expect(flat).toContain('1 Main Street')
		expect(flat).toContain('ada@example.org')
		expect(flat.indexOf('Stars Fall')).toBeGreaterThan(flat.indexOf('ada@example.org'))
		expect(flat[flat.indexOf('Stars Fall') + 1]).toBe('by Ada Writer')
	})

	test('END is printed only when asked for', async () => {
		const m = story([scene(p(text('x')))])
		expect(paragraphs((await build(m)).document).map(textOf)).not.toContain('END')
		const withEnd = paragraphs((await build(m, { endMark: true })).document).map(textOf)
		expect(withEnd.at(-1)).toBe('END')
	})
})

describe('scenes, marks and blocks', () => {
	test('two scenes are separated by a centred #; a scene break inside a scene is the same', async () => {
		const { document } = await build(
			story([
				scene(p(text('One.')), { type: 'scene_break' }, p(text('Two.'))),
				scene(p(text('Three.'))),
			]),
		)
		const flat = paragraphs(document).map((x) => [textOf(x), x] as const)
		const hashes = flat.filter(([t]) => t === '#')
		expect(hashes).toHaveLength(2)
		for (const [, xml] of hashes) expect(xml).toMatch(/<w:jc w:val="center"\/>/)
		const order = flat.map(([t]) => t).filter((t) => t && !/Ada|Main|ada@|about|Stars|^by/.test(t))
		expect(order).toEqual(['One.', '#', 'Two.', '#', 'Three.'])
	})

	test('an empty scene produces no stray #', async () => {
		const { document } = await build(
			story([scene(p(text('One.'))), scene(p()), scene(p(text('Two.')))]),
		)
		expect(paragraphs(document).filter((x) => textOf(x) === '#')).toHaveLength(1)
	})

	test('italic text is italic and not underlined', async () => {
		const { document } = await build(story([scene(p(text('plain '), text('slanted', 'em')))]))
		const run =
			(document.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? []).find((r) => r.includes('slanted')) ?? ''
		expect(run).toContain('<w:i/>')
		expect(run).not.toContain('<w:u ')
		const plain =
			(document.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? []).find((r) => r.includes('plain ')) ?? ''
		expect(plain).not.toContain('<w:i/>')
	})

	test('strong, underline and strike map to runs; provenance is ordinary text', async () => {
		const { document } = await build(
			story([
				scene(
					p(text('b', 'strong'), text('u', 'underline'), text('s', 'strike'), {
						type: 'text',
						text: 'ai',
						marks: [
							{
								type: 'provenance',
								attrs: { origin: 'ai', gen: '00000000-0000-4000-8000-000000000001' },
							},
						],
					}),
				),
			]),
		)
		const runs = document.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? []
		const of = (t: string) => runs.find((r) => textOf(r) === t) ?? ''
		expect(of('b')).toContain('<w:b/>')
		expect(of('u')).toContain('<w:u ')
		expect(of('s')).toContain('<w:strike/>')
		const ai = of('ai')
		expect(ai).not.toMatch(/<w:(b|i|u|strike)[ />]/)
	})

	test('headings are bold, unindented and kept with the next paragraph', async () => {
		const { document } = await build(
			story([
				scene({ type: 'heading', attrs: { level: 2 }, content: [text('Title')] }, p(text('x'))),
			]),
		)
		const h = paragraphs(document).find((x) => textOf(x) === 'Title') ?? ''
		expect(h).toContain('<w:keepNext/>')
		expect(h).toContain('<w:b/>')
		expect(h).toMatch(/w:firstLine="0"/)
	})

	test('block quotes are indented 720 on both sides without first-line indent', async () => {
		const { document } = await build(
			story([scene({ type: 'blockquote', content: [p(text('Quoted.'))] })]),
		)
		const q = paragraphs(document).find((x) => textOf(x) === 'Quoted.') ?? ''
		expect(q).toMatch(/<w:ind[^>]*w:left="720"/)
		expect(q).toMatch(/<w:ind[^>]*w:right="720"/)
		expect(q).toMatch(/w:firstLine="0"/)
	})
})

describe('novel layout', () => {
	const novel: Manuscript = {
		kind: 'novel',
		words: 5000,
		parts: [
			{
				title: 'Part One',
				chapters: [
					{ title: 'Chapter A', scenes: [scene(p(text('Alpha text.')))] },
					{ title: 'Chapter B', scenes: [scene(p(text('Beta text.')))] },
				],
			},
		],
	}

	test('chapters and parts start on a new page; the title sits a third of the way down', async () => {
		const { document } = await build(novel)
		const all = paragraphs(document)
		const flat = all.map(textOf)
		for (const title of ['Part One', 'Chapter A', 'Chapter B']) {
			const at = flat.indexOf(title)
			expect(at).toBeGreaterThan(0)
			// 9 empty lines of 24 pt (3 inches), the first with the page break, then the title.
			const before = all.slice(at - 9, at)
			expect(before.every((x) => textOf(x) === '')).toBe(true)
			expect(before[0]).toContain('<w:pageBreakBefore/>')
			expect(before.slice(1).some((x) => x.includes('<w:pageBreakBefore/>'))).toBe(false)
			expect(all[at]).toMatch(/<w:jc w:val="center"\/>/)
		}
		expect(all.filter((x) => x.includes('<w:pageBreakBefore/>'))).toHaveLength(3)
	})

	test('the title page comes first and has no page break', async () => {
		const { document } = await build(novel)
		const all = paragraphs(document)
		expect(all[0]).not.toContain('<w:pageBreakBefore/>')
		const flat = all.map(textOf)
		expect(flat.indexOf('Stars Fall')).toBeLessThan(flat.indexOf('Part One'))
	})

	test('a story has neither a title page break nor chapter page breaks', async () => {
		const { document } = await build(story([scene(p(text('x')))]))
		expect(document).not.toContain('<w:pageBreakBefore/>')
	})

	test('an untitled chapter in a novel still starts a new page', async () => {
		const m: Manuscript = {
			kind: 'novel',
			words: 10,
			parts: [{ title: '', chapters: [{ title: '', scenes: [scene(p(text('Loose.')))] }] }],
		}
		const { document } = await build(m)
		const all = paragraphs(document)
		const at = all.findIndex((x) => textOf(x) === 'Loose.')
		expect(all[at - 1]).toContain('<w:pageBreakBefore/>')
	})
})

describe('text fidelity', () => {
	test('the extracted text equals the manuscript text in order, plus the added lines', async () => {
		const scenes = [
			scene(p(text('Ålder är '), text('inte', 'em'), text(' allt.')), p(text('Second 😀 line.'))),
			scene({ type: 'scene_break' }, p(text('Third.'))),
		]
		const { document } = await build(story(scenes))
		const extracted = paragraphs(document)
			.map(textOf)
			.filter((t) => t !== '' && !/^(Ada Writer|1 Main Street|ada@|Stars Fall$|by )/.test(t))
		expect(extracted).toEqual(['Ålder är inte allt.', 'Second 😀 line.', '#', 'Third.'])
	})
})

describe('scene break edges', () => {
	test('neighbouring breaks collapse and none stands at a chapter edge', async () => {
		const { document } = await build(
			story([
				scene({ type: 'scene_break' }, p(text('One.')), { type: 'scene_break' }),
				scene({ type: 'scene_break' }, p(text('Two.')), { type: 'scene_break' }),
			]),
		)
		const body = paragraphs(document)
			.map(textOf)
			.filter((t) => t && !/Ada|Main|ada@|about|Stars|^by/.test(t))
		expect(body).toEqual(['One.', '#', 'Two.'])
	})
})

describe('header and properties', () => {
	test('without a surname or keyword the header is only the page number', async () => {
		const { zip, names } = await build(story([scene(p(text('x')))]), {
			surname: '',
			titleKeyword: '',
		})
		const headers = await Promise.all(
			names
				.filter((n) => /word\/header\d+\.xml/.test(n))
				.map(async (n) => (await zip.file(n)?.async('string')) ?? ''),
		)
		const full = headers.find((h) => h.includes('PAGE')) ?? ''
		expect(textOf(full)).toBe('')
		expect(full).not.toContain(' / ')
	})

	test('the file does not name an unknown last editor', async () => {
		const { read } = await build(story([scene(p(text('x')))]))
		expect(await read('docProps/core.xml')).not.toContain('Un-named')
	})
})
