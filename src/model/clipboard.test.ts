// Clipboard data from documents (docs/specs/07-cross-scene-editing.md, "Clipboard formats").
// Reading the HTML back is tested with a DOM in editor/clipboard/content.test.ts.
import { describe, expect, test } from 'bun:test'
import type { Node as PMNode } from 'prosemirror-model'
import { htmlOf, partOf, plainOf } from './clipboard'
import { prose } from './prose'
import { GEN_1 } from './test-docs'

const schema = prose.schema
const p = (...content: PMNode[]) => schema.node('paragraph', null, content)

const doc = schema.node('doc', null, [
	p(schema.text('One '), schema.text('two', [schema.mark('em')])),
	schema.node('scene_break'),
	schema.node('blockquote', null, [p(schema.text('Quoted')), p(schema.text('Again'))]),
	p(
		schema.text('Made by ', [schema.mark('provenance', { origin: 'ai', gen: GEN_1 })]),
		schema.text('<you> & "me"', [
			schema.mark('provenance', { origin: 'ai', gen: GEN_1 }),
			schema.mark('strong'),
		]),
	),
])

describe('plainOf', () => {
	test('blocks are separated by an empty line, a scene break is "#"; scenes join the same way', () => {
		const whole = partOf(doc, { from: null, to: null })
		expect(plainOf([whole])).toBe('One two\n\n#\n\nQuoted\n\nAgain\n\nMade by <you> & "me"')
		// Offsets are model/text.ts offsets: "One two\n\nQuoted\nAgain\n…"
		const cut = partOf(doc, { from: 4, to: 12 })
		expect(plainOf([cut])).toBe('two\n\n#\n\nQuo')
		expect(plainOf([cut, partOf(doc, { from: null, to: 3 })])).toBe('two\n\n#\n\nQuo\n\nOne')
	})
})

describe('htmlOf', () => {
	test('writes the schema’s DOM inside the marker element, escaped', () => {
		const html = htmlOf([partOf(doc, { from: null, to: null })])
		expect(html.startsWith('<div data-fjader="1"><p dir="auto">One <em>two</em></p><hr>')).toBe(
			true,
		)
		expect(html).toContain('&lt;you&gt; &amp; &quot;me&quot;')
		expect(html.endsWith('</div>')).toBe(true)
	})
})
