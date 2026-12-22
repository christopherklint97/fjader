import './test-dom'
import { describe, expect, test } from 'bun:test'
import JSZip from 'jszip'
import { blockText } from './blocks'
import {
	blocksFromText,
	decodeText,
	formatOf,
	ImportError,
	MAX_IMPORT_BYTES,
	readFile,
} from './read'
import { buildDocx, MIXED_ITEMS, MIXED_OPTIONS } from './test-fixtures'
import { checkDocx } from './zip-guard'

const file = (data: BlobPart | Uint8Array, name: string) => new File([data as BlobPart], name)

async function rejection(promise: Promise<unknown>): Promise<ImportError> {
	try {
		await promise
	} catch (error) {
		expect(error).toBeInstanceOf(ImportError)
		return error as ImportError
	}
	throw new Error('did not reject')
}

describe('DOCX', () => {
	test('italic, bold, a block quote, a page break and a footnote', async () => {
		const bytes = await buildDocx(MIXED_ITEMS, MIXED_OPTIONS)
		const { blocks, warnings } = await readFile(file(bytes, 'mixed.docx'))
		expect(blocks.map((b) => b.kind)).toEqual([
			'heading',
			'paragraph',
			'paragraph',
			'blockquote',
			'pagebreak',
			'paragraph',
		])
		expect(blocks[0]?.level).toBe(1)
		expect(blocks[1]?.runs).toEqual([
			{ text: 'Plain words, ' },
			{ text: 'slanted words', em: true },
			{ text: ' and ' },
			{ text: 'heavy words', strong: true },
			{ text: '.' },
		])
		expect(blockText(blocks[2] as never)).toBe('A line with a note in it.')
		expect(warnings).toEqual([{ kind: 'footnotes', count: 1 }])
	})

	test('underline, strike, centred paragraphs, images, tables, comments and tracked changes', async () => {
		const bytes = await buildDocx(
			[
				{ runs: [{ text: 'u', underline: true }, { text: 's', strike: true }, { image: true }] },
				{ centred: true, runs: ['* * *'] },
				{ table: [['a', 'b']] },
				{
					runs: [
						{ text: 'note', comment: 0 },
						{ text: ' kept', tracked: 'ins' },
						{ text: ' gone', tracked: 'del' },
					],
				},
			],
			{ comments: ['a comment'] },
		)
		const { blocks, warnings } = await readFile(file(bytes, 'x.docx'))
		expect(blocks.map(blockText)).toEqual(['us', '* * *', 'a', 'b', 'note kept'])
		expect(blocks[0]?.runs).toEqual([
			{ text: 'u', underline: true },
			{ text: 's', strike: true },
		])
		expect(blocks[1]?.centred).toBe(true)
		expect(warnings.map((w) => `${w.kind}:${w.count}`).sort()).toEqual([
			'comments:1',
			'images:1',
			'tables:1',
			'trackedChanges:2',
		])
	})

	test('a file that is not a DOCX is refused with a code', async () => {
		expect((await rejection(readFile(file('plain text', 'x.docx')))).code).toBe('notDocx')
		const zip = new JSZip()
		zip.file('hello.txt', 'x')
		const other = await zip.generateAsync({ type: 'uint8array' })
		expect((await rejection(readFile(file(other, 'x.docx')))).code).toBe('notDocx')
		const bytes = await buildDocx([{ runs: ['a'] }])
		expect((await rejection(readFile(file(bytes.slice(0, 200), 'x.docx')))).code).toBe('notDocx')
	})

	test('a corrupted entry is refused, not read', async () => {
		const bytes = await buildDocx([{ runs: ['some text to store'.repeat(50)] }])
		const damaged = bytes.slice()
		for (let i = 60; i < 140; i++) damaged[i] = (damaged[i] ?? 0) ^ 0xff
		const error = await rejection(readFile(file(damaged, 'x.docx')))
		expect(['unreadable', 'notDocx']).toContain(error.code)
	})
})

describe('zip bombs', () => {
	/** A DOCX whose main part inflates to `bytes` (zeros in a paragraph), a few KB on disk. */
	async function bomb(bytes: number): Promise<Uint8Array> {
		const filler = '<w:p><w:r><w:t>'.concat('a'.repeat(1024 * 1024), '</w:t></w:r></w:p>')
		return buildDocx([], {}, filler.repeat(Math.ceil(bytes / filler.length)))
	}

	test('an entry past the cap is refused before mammoth sees the file', async () => {
		const bytes = await bomb(8 * 2 ** 20)
		expect(bytes.length).toBeLessThan(200_000)
		const error = await rejection(
			checkDocx(bytes, { entries: 100, entryBytes: 2 ** 20, totalBytes: 2 ** 22 }),
		)
		expect(error.code).toBe('bomb')
		await checkDocx(bytes, { entries: 100, entryBytes: 2 ** 24, totalBytes: 2 ** 25 })
	})

	test('the total past the cap is refused, and so are too many entries', async () => {
		const zip = new JSZip()
		const base = await buildDocx([{ runs: ['a'] }])
		const loaded = await JSZip.loadAsync(base)
		for (const name of Object.keys(loaded.files))
			zip.file(name, (await loaded.file(name)?.async('uint8array')) ?? '')
		zip.file('word/a.xml', 'x'.repeat(3 * 2 ** 20))
		zip.file('word/b.xml', 'x'.repeat(3 * 2 ** 20))
		const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
		expect(
			(
				await rejection(
					checkDocx(bytes, { entries: 100, entryBytes: 2 ** 22, totalBytes: 5 * 2 ** 20 }),
				)
			).code,
		).toBe('bomb')
		expect(
			(await rejection(checkDocx(bytes, { entries: 3, entryBytes: 2 ** 22, totalBytes: 2 ** 26 })))
				.code,
		).toBe('bomb')
	})

	test('a declared size that lies is caught', async () => {
		const bytes = await buildDocx([{ runs: ['a'.repeat(500)] }])
		const lying = bytes.slice()
		const view = new DataView(lying.buffer)
		// Central directory entries: shrink the declared uncompressed size of each.
		for (let at = 0; at < lying.length - 46; at++) {
			if (view.getUint32(at, true) === 0x02014b50) view.setUint32(at + 24, 3, true)
		}
		const error = await rejection(checkDocx(lying))
		expect(error.code).toBe('unreadable')
	})

	test('mammoth is given only the parts that were checked', async () => {
		const zip = new JSZip()
		const base = await JSZip.loadAsync(await buildDocx([{ runs: ['kept'] }]))
		for (const name of Object.keys(base.files))
			zip.file(name, (await base.file(name)?.async('uint8array')) ?? '')
		zip.file('word/main.bin', new Uint8Array(4 * 2 ** 20))
		zip.file('word/media/big.png', new Uint8Array(2 ** 20))
		const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
		const { bytes: rebuilt } = await checkDocx(bytes)
		const out = await JSZip.loadAsync(rebuilt)
		expect((await out.file('word/main.bin')?.async('uint8array'))?.length).toBe(0)
		expect((await out.file('word/media/big.png')?.async('uint8array'))?.length).toBe(0)
		expect(await out.file('word/document.xml')?.async('string')).toContain('kept')
	})

	test('two entries with one name are refused', async () => {
		const zip = new JSZip()
		const base = await JSZip.loadAsync(await buildDocx([{ runs: ['a'] }]))
		for (const name of Object.keys(base.files))
			zip.file(name, (await base.file(name)?.async('uint8array')) ?? '')
		zip.file('word/a.xml', '<a/>')
		zip.file('word/b.xml', '<b/>')
		const bytes = await zip.generateAsync({ type: 'uint8array' })
		const text = new TextDecoder('latin1').decode(bytes)
		for (let at = text.indexOf('word/b.xml'); at >= 0; at = text.indexOf('word/b.xml', at + 1)) {
			bytes.set(new TextEncoder().encode('word/a.xml'), at)
		}
		expect((await rejection(checkDocx(bytes))).code).toBe('unreadable')
	})

	test('images are not inflated', async () => {
		const zip = new JSZip()
		const base = await JSZip.loadAsync(await buildDocx([{ runs: ['a'] }]))
		for (const name of Object.keys(base.files))
			zip.file(name, (await base.file(name)?.async('uint8array')) ?? '')
		zip.file('word/media/big.png', new Uint8Array(20 * 2 ** 20))
		const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
		await checkDocx(bytes, { entries: 100, entryBytes: 2 ** 20, totalBytes: 2 ** 21 })
	})

	test('a file over 50 MB is refused without being read', async () => {
		const big = new File([new Uint8Array(MAX_IMPORT_BYTES + 1)], 'huge.docx')
		expect((await rejection(readFile(big))).code).toBe('tooLarge')
	})

	test('a file type that is not offered is refused', async () => {
		expect((await rejection(readFile(file('x', 'book.rtf')))).code).toBe('unsupported')
	})
})

describe('Markdown', () => {
	test('8: # makes chapters (the highest level) and ## stays a heading', async () => {
		const md = '# One\n\nText of one.\n\n## A section\n\nMore *text*.\n\n# Two\n\nFinal.\n'
		const { blocks } = await readFile(file(md, 'b.md'))
		expect(blocks.map((b) => `${b.kind}${b.level ?? ''}:${blockText(b)}`)).toEqual([
			'heading1:One',
			'paragraph:Text of one.',
			'heading2:A section',
			'paragraph:More text.',
			'heading1:Two',
			'paragraph:Final.',
		])
		expect(blocks[3]?.runs[1]).toEqual({ text: 'text', em: true })
	})

	test('scene breaks: ---, ***, * * * and a lone # are all scene-break lines', async () => {
		const { blocks } = await readFile(
			file('a\n\n***\n\nb\n\n* * *\n\nc\n\n#\n\nd\n\n- - -\n\ne\n', 'x.markdown'),
		)
		expect(blocks.map(blockText)).toEqual(['a', '***', 'b', '***', 'c', '#', 'd', '***', 'e'])
	})

	test('--- right under a line of text is a scene break, not a heading', async () => {
		const { blocks } = await readFile(file('Para one\n---\n\nPara two\n', 'x.md'))
		expect(blocks.map((b) => `${b.kind}:${blockText(b)}`)).toEqual([
			'paragraph:Para one',
			'paragraph:***',
			'paragraph:Para two',
		])
	})

	test('raw HTML in Markdown is read as text only', async () => {
		const md =
			'Hello <script>globalThis.__pwned = 1</script><img src=x onerror="globalThis.__pwned = 2"> [link](javascript:globalThis.__pwned=3) ![pic](http://example.invalid/p.png)\n\n<iframe src="http://example.invalid"></iframe>\n'
		const { blocks, warnings } = await readFile(file(md, 'x.md'))
		expect(blocks.map(blockText).join('\n')).not.toMatch(/pwned|example/)
		expect(blockText(blocks[0] as never)).toContain('Hello')
		expect(warnings.some((w) => w.kind === 'images')).toBe(true)
		expect((globalThis as { __pwned?: number }).__pwned).toBeUndefined()
	})

	test('deep block-quote nesting ends in blocks or a refusal, not a crash', async () => {
		const md = `${'> '.repeat(20_000)}deep\n`
		try {
			const { blocks } = await readFile(file(md, 'x.md'))
			expect(blocks.map(blockText).join('')).toContain('deep')
		} catch (error) {
			expect(error).toBeInstanceOf(ImportError)
		}
	})
})

describe('plain text', () => {
	test('9: Windows line endings and no empty lines make one paragraph per line', async () => {
		const { blocks } = await readFile(file('first line\r\nsecond line\r\nthird line\r\n', 'x.txt'))
		expect(blocks.map(blockText)).toEqual(['first line', 'second line', 'third line'])
	})

	test('empty lines separate paragraphs; lines inside one are joined', () => {
		expect(blocksFromText('a\nb\n\n\n  \nc\r\n\r\nd').map(blockText)).toEqual(['a b', 'c', 'd'])
		expect(blocksFromText('').map(blockText)).toEqual([])
	})

	test('UTF-8 (with or without a mark) and UTF-16 with a mark', () => {
		const utf8 = new TextEncoder().encode('Fjäder ✓')
		expect(decodeText(utf8)).toBe('Fjäder ✓')
		expect(decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8]))).toBe('Fjäder ✓')
		const le = new Uint8Array(2 + 2 * 'Fjäder'.length)
		le.set([0xff, 0xfe])
		const be = new Uint8Array(le.length)
		be.set([0xfe, 0xff])
		for (let i = 0; i < 'Fjäder'.length; i++) {
			const code = 'Fjäder'.charCodeAt(i)
			le[2 + 2 * i] = code & 0xff
			le[3 + 2 * i] = code >> 8
			be[2 + 2 * i] = code >> 8
			be[3 + 2 * i] = code & 0xff
		}
		expect(decodeText(le)).toBe('Fjäder')
		expect(decodeText(be)).toBe('Fjäder')
	})
})

test('formatOf', () => {
	expect(formatOf('A.DOCX')).toBe('docx')
	expect(formatOf('a.md')).toBe('markdown')
	expect(formatOf('a.markdown')).toBe('markdown')
	expect(formatOf('a.txt')).toBe('text')
	expect(formatOf('a.doc')).toBeNull()
	expect(formatOf('docx')).toBeNull()
})
