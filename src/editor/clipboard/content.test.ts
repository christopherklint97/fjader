// Reading the clipboard for a paste over a cross-scene selection.
import { afterAll, describe, expect, test } from 'bun:test'
import { clipboardOf, partOf, pieceOf } from '../../model/clipboard'
import { prose } from '../../model/prose'
import { GEN_1 } from '../../model/test-docs'
import { installTestDom, removeTestDom } from '../test-dom'
import { sliceFromClipboard } from './content'

installTestDom()
afterAll(() => removeTestDom())

const schema = prose.schema
const data = (types: Record<string, string>) => ({ getData: (type: string) => types[type] ?? '' })
const ai = () => schema.mark('provenance', { origin: 'ai', gen: GEN_1 })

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
