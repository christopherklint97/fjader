import './test-dom'
import { describe, expect, test } from 'bun:test'
import { blockText } from './blocks'
import { blocksFromHtml } from './html'

const flag = globalThis as unknown as { __pwned?: number }

describe('blocksFromHtml', () => {
	test('6: script, image and javascript: link give one paragraph, one warning, and run nothing', () => {
		flag.__pwned = undefined
		const html =
			'<p>Hi<script>globalThis.__pwned = 1</script><img src=x onerror="globalThis.__pwned = 2"> <a href="javascript:globalThis.__pwned = 3">there</a></p>'
		const { blocks, warnings } = blocksFromHtml(html)
		expect(blocks.map(blockText)).toEqual(['Hi there'])
		expect(warnings).toEqual([{ kind: 'images', count: 1 }])
		expect(flag.__pwned).toBeUndefined()
	})

	test('elements off the list contribute their text; scripts, styles and frames contribute none', () => {
		const html =
			'<div onclick="x()"><style>p{color:red}</style><span style="color:red">kept</span> <iframe src="http://example.invalid/">frame text</iframe><svg onload="x()"><text>svg text</text></svg><noscript>nope</noscript><template><p>tpl</p></template><textarea>area</textarea><object data="x">obj</object>and more</div>'
		expect(blocksFromHtml(html).blocks.map(blockText)).toEqual(['kept and more'])
	})

	test('keeps paragraphs, headings, block quotes and the four marks', () => {
		const html =
			'<h2>Title</h2><p>a <em>b</em><i>c</i> <strong>d</strong> <u>e</u> <s>f</s><del>g</del> <b><i>h</i></b></p><blockquote><p>q1</p><p>q2</p></blockquote>'
		const { blocks } = blocksFromHtml(html)
		expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'blockquote', 'blockquote'])
		expect(blocks[0]?.level).toBe(2)
		expect(blocks[1]?.runs).toEqual([
			{ text: 'a ' },
			{ text: 'bc', em: true },
			{ text: ' ' },
			{ text: 'd', strong: true },
			{ text: ' ' },
			{ text: 'e', underline: true },
			{ text: ' ' },
			{ text: 'fg', strike: true },
			{ text: ' ' },
			{ text: 'h', em: true, strong: true },
		])
	})

	test('a line break inside a paragraph is a paragraph break; in a heading, a space', () => {
		const { blocks } = blocksFromHtml('<p>one<br>two<br><em>three</em></p><h1>a<br>b</h1>')
		expect(blocks.map(blockText)).toEqual(['one', 'two', 'three', 'a b'])
		expect(blocks[2]?.runs[0]?.em).toBe(true)
	})

	test('empty paragraphs are dropped and white space is collapsed', () => {
		const { blocks } = blocksFromHtml('<p> </p><p>\n  a \n  b  </p><p><br></p><p>&nbsp;</p>')
		expect(blocks.map(blockText)).toEqual(['a b'])
	})

	test('tables and lists become paragraphs and are counted; nested ones count once', () => {
		const html =
			'<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table><ul><li>x<ul><li>y</li></ul></li><li>z</li></ul>'
		const { blocks, warnings } = blocksFromHtml(html)
		expect(blocks.map(blockText)).toEqual(['a', 'b', 'c', 'x', 'y', 'z'])
		expect(warnings).toEqual([
			{ kind: 'tables', count: 1 },
			{ kind: 'lists', count: 1 },
		])
	})

	test('mammoth footnote and comment markup is dropped and counted', () => {
		const html =
			'<p>a<sup><a href="#footnote-1" id="footnote-ref-1">[1]</a></sup> b<sup><a href="#comment-0" id="comment-ref-0">[A1]</a></sup></p><ol><li id="footnote-1"><p>note <a href="#footnote-ref-1">↑</a></p></li></ol><dl><dt id="comment-0">Comment [A1]</dt><dd><p>text</p></dd></dl>'
		const { blocks, warnings } = blocksFromHtml(html)
		expect(blocks.map(blockText)).toEqual(['a b'])
		expect(warnings).toEqual([
			{ kind: 'footnotes', count: 1 },
			{ kind: 'comments', count: 1 },
		])
	})

	test('the page-break marker is a block of its own, once, and splits its paragraph', () => {
		const { blocks } = blocksFromHtml(
			'<p>a<hr class="fj-page-break">b</p><p><hr class="fj-page-break"></p><hr class="fj-page-break"><p>c</p>',
		)
		expect(blocks.map((b) => b.kind)).toEqual([
			'paragraph',
			'pagebreak',
			'paragraph',
			'pagebreak',
			'paragraph',
		])
	})

	test('a thematic break is a line of three asterisks; an empty heading, when asked, is # lines', () => {
		expect(blocksFromHtml('<p>a</p><hr><p>b</p>').blocks.map(blockText)).toEqual(['a', '***', 'b'])
		expect(
			blocksFromHtml('<h1></h1><h3></h3><h2>x</h2>', { emptyHeadingIsText: true }).blocks.map(
				blockText,
			),
		).toEqual(['#', '###', 'x'])
		expect(blocksFromHtml('<h1></h1>').blocks).toEqual([])
	})

	test('centred paragraphs are marked', () => {
		const { blocks } = blocksFromHtml(
			'<p class="fj-centred">* * *</p><p align="center">~</p><center>x</center>',
		)
		expect(blocks.map((b) => b.centred)).toEqual([true, true, true])
	})

	test('huge nesting does not overflow the stack and keeps the text', () => {
		const depth = 5_000
		const html = `${'<div><b>'.repeat(depth)}deep${'</b></div>'.repeat(depth)}<p>after</p>`
		const { blocks } = blocksFromHtml(html)
		expect(blocks.map(blockText).join('|')).toContain('deep')
		expect(blocks.map(blockText)).toContain('after')
	})

	test('a document of many blocks is read in one pass', () => {
		const html = '<p>word word word</p>'.repeat(20_000)
		expect(blocksFromHtml(html).blocks).toHaveLength(20_000)
	})

	test('event-handler attributes and data URLs are never read', () => {
		const html =
			'<p onmouseover="globalThis.__pwned = 4"><a href="data:text/html,<script>1</script>">link</a><img src="data:image/gif;base64,R0lGOD" alt="alt text"></p>'
		const { blocks, warnings } = blocksFromHtml(html)
		expect(blocks.map(blockText)).toEqual(['link'])
		expect(warnings).toEqual([{ kind: 'images', count: 1 }])
		expect(flag.__pwned).toBeUndefined()
	})
})
