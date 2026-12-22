// Reading the clipboard for a paste over a cross-scene selection.
import { afterAll, describe, expect, test } from 'bun:test'
import { DOMParser as PMDOMParser } from 'prosemirror-model'
import { clipboardOf, htmlOf, partOf, pieceOf } from '../../model/clipboard'
import { prose } from '../../model/prose'
import { GEN_1 } from '../../model/test-docs'
import { installTestDom, removeTestDom } from '../test-dom'
import { clipboardParser, sliceFromClipboard } from './content'

installTestDom()
afterAll(() => removeTestDom())

const schema = prose.schema
const data = (types: Record<string, string>) => ({ getData: (type: string) => types[type] ?? '' })
const ai = () => schema.mark('provenance', { origin: 'ai', gen: GEN_1 })

describe('htmlOf read back', () => {
	const doc = schema.node('doc', null, [
		schema.node('paragraph', null, [schema.text('One '), schema.text('two', [schema.mark('em')])]),
		schema.node('scene_break'),
		schema.node('blockquote', null, [
			schema.node('paragraph', null, schema.text('Quoted')),
			schema.node('paragraph', null, schema.text('Again')),
		]),
		schema.node('paragraph', null, [
			schema.text('Made by ', [ai()]),
			schema.text('<you> & "me"', [ai(), schema.mark('strong')]),
		]),
	])
	const parse = (html: string) => {
		const host = document.createElement('div')
		host.innerHTML = html
		return PMDOMParser.fromSchema(schema).parse(host.firstElementChild as HTMLElement)
	}

	test('gives the same document, provenance included', () => {
		expect(parse(htmlOf([partOf(doc, { from: null, to: null })])).eq(doc)).toBe(true)
	})

	test('without the marker element, provenance is not read back', () => {
		const html = htmlOf([partOf(doc, { from: 22, to: null })])
		const back = parse(html.replace(' data-fjader="1"', ''))
		let marked = false
		back.descendants((node) => {
			if (node.marks.some((m) => m.type.name === 'provenance')) marked = true
		})
		expect(marked).toBe(false)
		expect(back.textContent).toBe('Made by <you> & "me"')
	})
})

describe('sliceFromClipboard', () => {
	test('the app’s HTML keeps provenance and the blocks', () => {
		const source = schema.node('doc', null, [
			schema.node('paragraph', null, [schema.text('Plain '), schema.text('made', [ai()])]),
			schema.node('paragraph', null, schema.text('Second')),
		])
		const copied = clipboardOf([pieceOf(partOf(source, { from: null, to: null }))])
		const slice = sliceFromClipboard(data({ 'text/html': copied.html }), schema, document)
		expect(slice?.content.childCount).toBe(2)
		expect(slice?.openStart).toBe(1)
		const made = slice?.content.firstChild?.lastChild
		expect(made?.text).toBe('made')
		expect(made?.marks.map((m) => m.attrs)).toEqual([{ origin: 'ai', gen: GEN_1 }])
	})

	test('HTML from elsewhere carries no provenance', () => {
		const html = `<p>a<span data-prov="ai" data-gen="${GEN_1}">b</span></p>`
		const slice = sliceFromClipboard(data({ 'text/html': html }), schema, document)
		expect(slice?.content.firstChild?.textContent).toBe('ab')
		slice?.content.descendants((node) => {
			expect(node.marks).toEqual([])
		})
	})

	test('plain text becomes one paragraph per line, without marks', () => {
		const slice = sliceFromClipboard(
			data({ 'text/plain': 'One\n\nTwo\r\nThree' }),
			schema,
			document,
		)
		const texts: string[] = []
		slice?.content.forEach((node) => {
			texts.push(node.textContent)
		})
		expect(texts).toEqual(['One', 'Two', 'Three'])
		expect(sliceFromClipboard(data({}), schema, document)).toBeNull()
	})
})

describe('white space in the app’s HTML', () => {
	const para = (text: string) => schema.node('paragraph', null, schema.text(text))
	const roundTrip = (text: string) => {
		const doc = schema.node('doc', null, [para(text)])
		const { html } = clipboardOf([pieceOf(partOf(doc, { from: 0, to: text.length }))])
		return sliceFromClipboard(data({ 'text/html': html }), schema, document)?.content.firstChild
			?.textContent
	}

	test('a cut word keeps its trailing space, and runs of spaces stay', () => {
		expect(roundTrip('light ')).toBe('light ')
		expect(roundTrip(' turned')).toBe(' turned')
		expect(roundTrip('two  spaces')).toBe('two  spaces')
	})

	test('the editors read it with the same parser: spaces kept inside the marker only', () => {
		const parse = (html: string) => {
			const host = document.createElement('div')
			host.innerHTML = html
			return clipboardParser(schema).parseSlice(host).content.firstChild?.textContent
		}
		expect(parse('<div data-fjader="1"><p>a  b </p></div>')).toBe('a  b ')
		expect(parse('<p>a  b </p>')).toBe('a b')
	})
})
