import { describe, expect, test } from 'bun:test'
import { prose } from './prose'
import { generatedDocs } from './test-docs'
import { countWords, offsetAtPos, plainText, posAtOffset, statsOf } from './text'

const schema = prose.schema
const p = (text: string) => schema.node('paragraph', null, text ? [schema.text(text)] : [])

describe('plainText', () => {
	test('joins text blocks with "\\n", a scene break as an empty string', () => {
		const doc = schema.node('doc', null, [
			p('One'),
			p('Two'),
			schema.node('scene_break'),
			schema.node('blockquote', null, [p('Three'), p('Four')]),
		])
		expect(plainText(doc)).toBe(['One', 'Two', '', 'Three', 'Four'].join('\n'))
	})

	test('includes headings', () => {
		const doc = schema.node('doc', null, [
			schema.node('heading', { level: 2 }, [schema.text('H')]),
			p('b'),
		])
		expect(plainText(doc)).toBe('H\nb')
	})
})

describe('positions', () => {
	const docs = generatedDocs(200, 7)

	test('offsetAtPos(posAtOffset(n)) === n for every offset of generated documents', () => {
		for (const doc of docs) {
			const length = plainText(doc).length
			for (let n = 0; n <= length; n++) {
				const pos = posAtOffset(doc, n)
				expect(pos).toBeGreaterThanOrEqual(0)
				expect(pos).toBeLessThanOrEqual(doc.content.size)
				expect(offsetAtPos(doc, pos)).toBe(n)
			}
		}
	})

	test('the character at an offset is the character after its position', () => {
		for (const doc of docs) {
			const text = plainText(doc)
			for (let n = 0; n < text.length; n++) {
				if (text[n] === '\n') continue
				const pos = posAtOffset(doc, n)
				expect(doc.textBetween(pos, pos + 1)).toBe(text[n] as string)
			}
		}
	})

	test('an offset on "\\n" maps to the end of the block before it', () => {
		const doc = schema.node('doc', null, [p('ab'), p('cd')])
		expect(posAtOffset(doc, 2)).toBe(3) // end of "ab"
		expect(posAtOffset(doc, 3)).toBe(5) // start of "cd"
	})

	test('offsets are clamped to the text', () => {
		const doc = schema.node('doc', null, [p('ab')])
		expect(posAtOffset(doc, -4)).toBe(1)
		expect(posAtOffset(doc, 99)).toBe(3)
		expect(offsetAtPos(doc, 0)).toBe(0)
		expect(offsetAtPos(doc, doc.content.size)).toBe(2)
	})

	test('every position maps to an offset within the text, in order', () => {
		for (const doc of docs.slice(0, 50)) {
			let previous = 0
			for (let pos = 0; pos <= doc.content.size; pos++) {
				const offset = offsetAtPos(doc, pos)
				expect(offset).toBeGreaterThanOrEqual(previous)
				expect(offset).toBeLessThanOrEqual(plainText(doc).length)
				previous = offset
			}
		}
	})
})

describe('counts', () => {
	test('countWords counts runs of non-white-space', () => {
		expect(countWords('')).toBe(0)
		expect(countWords('  ')).toBe(0)
		expect(countWords('one two\nthree\u00a0four  five')).toBe(5)
		expect(countWords('isn’t it-so')).toBe(2)
	})

	test('statsOf agrees with countWords(plainText(doc))', () => {
		for (const doc of generatedDocs(200, 3)) {
			const text = plainText(doc)
			expect(statsOf(doc)).toEqual({
				words: countWords(text),
				chars: text.length,
				blocks: doc.childCount,
			})
		}
	})

	test('statsOf and plainText take under 5 ms on a 10,000-word scene', () => {
		const sentence = 'The quick brown fox jumps over the lazy dog again and again today. '
		const paragraphs = []
		for (let i = 0; i < 260; i++) paragraphs.push(p(sentence.repeat(3).trim()))
		const doc = schema.node('doc', null, paragraphs)
		expect(statsOf(doc).words).toBeGreaterThanOrEqual(10_000)
		const median = (fn: () => void) => {
			const times: number[] = []
			for (let i = 0; i < 7; i++) {
				const start = performance.now()
				fn()
				times.push(performance.now() - start)
			}
			return times.sort((a, b) => a - b)[3] as number
		}
		expect(median(() => plainText(doc))).toBeLessThan(5)
		expect(median(() => statsOf(doc))).toBeLessThan(5)
	})
})
