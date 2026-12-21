import { describe, expect, test } from 'bun:test'
import { toggleMark } from 'prosemirror-commands'
import type { Mark, Node as PMNode } from 'prosemirror-model'
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state'
import { prose } from './prose'
import { provenancePlugin } from './provenance'
import { GEN_1, GEN_2, GEN_9, random } from './test-docs'

const schema = prose.schema
const prov = (origin: 'ai' | 'ai-edited', gen = GEN_1) => schema.mark('provenance', { origin, gen })
const em = schema.mark('em')

/** <p>typed |AI TEXT| typed</p>: the ai span "AI TEXT" runs from 7 to 14. */
function setup(origin: 'ai' | 'ai-edited' = 'ai'): EditorState {
	const doc = schema.node('doc', null, [
		schema.node('paragraph', null, [
			schema.text('typed '),
			schema.text('AI TEXT', [prov(origin)]),
			schema.text(' typed'),
		]),
	])
	return EditorState.create({ doc, plugins: [provenancePlugin()] })
}

/** The text runs of the first paragraph as [text, origin or null]. */
function runs(doc: PMNode, block = 0): [string, string | null][] {
	const out: [string, string | null][] = []
	doc.child(block).forEach((node) => {
		const mark = node.marks.find((m: Mark) => m.type.name === 'provenance')
		const origin = mark ? (mark.attrs.origin as string) : null
		const last = out[out.length - 1]
		if (last && last[1] === origin) last[0] += node.text ?? ''
		else out.push([node.text ?? '', origin])
	})
	return out
}

function apply(state: EditorState, build: (tr: Transaction) => void): EditorState {
	const tr = state.tr
	build(tr)
	return state.apply(tr)
}

function typeAt(state: EditorState, pos: number, text: string): EditorState {
	const withCaret = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)))
	return apply(withCaret, (tr) => tr.insertText(text))
}

describe('provenance rule 1: changes inside an ai span', () => {
	test('a character typed strictly inside makes the whole span ai-edited and carries the mark', () => {
		const next = typeAt(setup(), 9, 'x') // "AI|" + "x" + " TEXT"
		expect(runs(next.doc)).toEqual([
			['typed ', null],
			['AIx TEXT', 'ai-edited'],
			[' typed', null],
		])
	})

	test('text inserted inside without the mark (a replace) still takes the span mark', () => {
		const next = apply(setup(), (tr) => tr.replaceWith(9, 9, schema.text('plain')))
		expect(runs(next.doc)).toEqual([
			['typed ', null],
			['AIplain TEXT', 'ai-edited'],
			[' typed', null],
		])
	})

	test('deleting part of the span makes the rest ai-edited', () => {
		const middle = apply(setup(), (tr) => tr.delete(9, 11))
		expect(runs(middle.doc)).toEqual([
			['typed ', null],
			['AIEXT', 'ai-edited'],
			[' typed', null],
		])
		const fromEdge = apply(setup(), (tr) => tr.delete(4, 9)) // "ed AI" removed
		expect(runs(fromEdge.doc)).toEqual([
			['typ', null],
			[' TEXT', 'ai-edited'],
			[' typed', null],
		])
		const toEdge = apply(setup(), (tr) => tr.delete(12, 16)) // "XT t" removed
		expect(runs(toEdge.doc)).toEqual([
			['typed ', null],
			['AI TE', 'ai-edited'],
			['yped', null],
		])
	})

	test('deleting the whole span removes it and marks nothing', () => {
		const next = apply(setup(), (tr) => tr.delete(7, 14))
		expect(runs(next.doc)).toEqual([['typed  typed', null]])
	})

	test('replacing a selection inside the span', () => {
		const next = apply(setup(), (tr) => tr.insertText('yy', 8, 10))
		expect(runs(next.doc)).toEqual([
			['typed ', null],
			['AyyTEXT', 'ai-edited'],
			[' typed', null],
		])
	})

	test('splitting the paragraph inside the span marks both halves', () => {
		const next = apply(setup(), (tr) => tr.split(9))
		expect(runs(next.doc, 0)).toEqual([
			['typed ', null],
			['AI', 'ai-edited'],
		])
		expect(runs(next.doc, 1)).toEqual([
			[' TEXT', 'ai-edited'],
			[' typed', null],
		])
	})

	test('a span inside an em run is still one span', () => {
		const state = apply(setup(), (tr) => tr.addMark(7, 10, em))
		const next = typeAt(state, 12, 'z')
		expect(runs(next.doc)).toEqual([
			['typed ', null],
			['AI TEzXT', 'ai-edited'],
			[' typed', null],
		])
	})

	test('only the contiguous span with that gen changes', () => {
		const doc = schema.node('doc', null, [
			schema.node('paragraph', null, [
				schema.text('one', [prov('ai', GEN_1)]),
				schema.text(' '),
				schema.text('two', [prov('ai', GEN_1)]),
				schema.text('three', [prov('ai', GEN_2)]),
			]),
		])
		const state = EditorState.create({ doc, plugins: [provenancePlugin()] })
		const next = typeAt(state, 2, 'x')
		expect(runs(next.doc)).toEqual([
			['oxne', 'ai-edited'],
			[' ', null],
			['twothree', 'ai'],
		])
	})

	test('typing inside an ai-edited span keeps it ai-edited and marks the text', () => {
		const next = typeAt(setup('ai-edited'), 9, 'x')
		expect(runs(next.doc)).toEqual([
			['typed ', null],
			['AIx TEXT', 'ai-edited'],
			[' typed', null],
		])
	})
})

describe('provenance: edges', () => {
	test('typing at either edge produces unmarked text', () => {
		const before = typeAt(setup(), 7, 'a')
		expect(runs(before.doc)).toEqual([
			['typed a', null],
			['AI TEXT', 'ai'],
			[' typed', null],
		])
		const after = typeAt(setup(), 14, 'b')
		expect(runs(after.doc)).toEqual([
			['typed ', null],
			['AI TEXT', 'ai'],
			['b typed', null],
		])
	})

	test('typing at the edge of a span at the start or end of a paragraph', () => {
		const doc = schema.node('doc', null, [
			schema.node('paragraph', null, [schema.text('AI', [prov('ai')])]),
		])
		const state = EditorState.create({ doc, plugins: [provenancePlugin()] })
		expect(runs(typeAt(state, 1, 'a').doc)).toEqual([
			['a', null],
			['AI', 'ai'],
		])
		expect(runs(typeAt(state, 3, 'b').doc)).toEqual([
			['AI', 'ai'],
			['b', null],
		])
	})
})

describe('provenance rules 2 and 3: the origin never goes back', () => {
	test('toggling italic over an ai span leaves it ai', () => {
		const state = setup()
		const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 7, 14)))
		let next = selected
		toggleMark(schema.marks.em as never)(selected, (tr) => {
			next = selected.apply(tr)
		})
		expect(runs(next.doc)).toEqual([
			['typed ', null],
			['AI TEXT', 'ai'],
			[' typed', null],
		])
		expect(
			next.doc
				.child(0)
				.child(1)
				.marks.some((m) => m.type.name === 'em'),
		).toBe(true)
	})

	const attempts: [string, (tr: Transaction) => void][] = [
		['removing the provenance mark', (tr) => tr.removeMark(7, 14, schema.marks.provenance)],
		['removing every mark', (tr) => tr.removeMark(0, 21)],
		['removing part of the mark', (tr) => tr.removeMark(8, 10, schema.marks.provenance)],
		['setting the origin back to ai', (tr) => tr.addMark(7, 14, prov('ai'))],
		[
			'changing the gen',
			(tr) => tr.addMark(7, 14, prov('ai-edited', '00000000-0000-4000-8000-00000000000f')),
		],
		[
			'turning the block into a heading',
			(tr) => tr.setBlockType(1, 21, schema.nodes.heading as never, { level: 1 }),
		],
		[
			'adding and removing italic',
			(tr) => {
				tr.addMark(7, 14, em)
				tr.removeMark(7, 14, em)
			},
		],
	]

	for (const [name, change] of attempts) {
		test(`an ai-edited span stays ai-edited: ${name}`, () => {
			const next = apply(setup('ai-edited'), change)
			expect(runs(next.doc)).toEqual([
				['typed ', null],
				['AI TEXT', 'ai-edited'],
				[' typed', null],
			])
		})
	}

	test('an ai span cannot be made typed', () => {
		const next = apply(setup('ai'), (tr) => tr.removeMark(0, 21, schema.marks.provenance))
		expect(runs(next.doc)).toEqual([
			['typed ', null],
			['AI TEXT', 'ai'],
			[' typed', null],
		])
	})

	test('an ai span may become ai-edited directly', () => {
		const next = apply(setup('ai'), (tr) => tr.addMark(7, 14, prov('ai-edited')))
		expect(runs(next.doc)[1]).toEqual(['AI TEXT', 'ai-edited'])
	})

	test('typed text may be marked ai (the AI phase inserts it that way)', () => {
		const next = apply(setup('ai'), (tr) => tr.addMark(1, 6, prov('ai', GEN_9)))
		expect(runs(next.doc)[0]).toEqual(['typed', 'ai'])
	})

	test('a transaction without changes adds nothing', () => {
		const state = setup()
		const next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 9)))
		expect(next.doc.eq(state.doc)).toBe(true)
	})
})

describe('provenance: random formatting never lowers an origin', () => {
	test('500 random mark and block-type changes', () => {
		const rnd = random(5)
		const gens = [GEN_1, GEN_2]
		const rank = (m: Mark | undefined) => (!m ? 0 : m.attrs.origin === 'ai' ? 1 : 2)
		const doc = schema.node('doc', null, [
			schema.node('paragraph', null, [
				schema.text('aa'),
				schema.text('bbbb', [prov('ai', GEN_1)]),
				schema.text('cc'),
				schema.text('dddd', [prov('ai-edited', GEN_2)]),
			]),
			schema.node('paragraph', null, [schema.text('eeee', [prov('ai', GEN_2)]), schema.text('ff')]),
		])
		let state = EditorState.create({ doc, plugins: [provenancePlugin()] })
		for (let i = 0; i < 500; i++) {
			const size = state.doc.content.size
			const a = Math.floor(rnd() * size)
			const b = a + Math.floor(rnd() * (size - a))
			const before = state.doc
			const choice = Math.floor(rnd() * 5)
			const gen = gens[Math.floor(rnd() * 2)] as string
			state = apply(state, (tr) => {
				if (choice === 0) tr.removeMark(a, b)
				else if (choice === 1) tr.removeMark(a, b, schema.marks.provenance)
				else if (choice === 2) tr.addMark(a, b, prov(rnd() < 0.5 ? 'ai' : 'ai-edited', gen))
				else if (choice === 3) tr.addMark(a, b, em)
				else tr.setBlockType(a, b, schema.nodes.heading as never, { level: 2 })
			})
			// Positions do not move under these changes: compare character by character.
			before.nodesBetween(0, before.content.size, (node, pos) => {
				if (!node.isText) return
				const old = node.marks.find((m) => m.type.name === 'provenance')
				if (!old) return
				for (let at = pos; at < pos + node.nodeSize; at++) {
					const current = state.doc.nodeAt(at)?.marks.find((m) => m.type.name === 'provenance')
					expect(current?.attrs.gen).toBe(old.attrs.gen)
					expect(rank(current)).toBeGreaterThanOrEqual(rank(old))
				}
			})
		}
	})
})

describe('provenance: a span across text blocks', () => {
	test('a change in one block turns the whole contiguous span into ai-edited', () => {
		const ai = prov('ai')
		const doc = schema.node('doc', null, [
			schema.node('paragraph', null, [schema.text('typed '), schema.text('one', [ai])]),
			schema.node('paragraph', null, [schema.text('two', [ai])]),
			schema.node('blockquote', null, [
				schema.node('paragraph', null, [schema.text('three', [ai]), schema.text(' typed')]),
			]),
			schema.node('scene_break'),
			schema.node('paragraph', null, [schema.text('four', [ai])]),
		])
		const state = EditorState.create({ doc, plugins: [provenancePlugin()] })
		// "two" runs from 12 to 15; type inside it.
		const next = typeAt(state, 14, 'x')
		expect(runs(next.doc, 0)).toEqual([
			['typed ', null],
			['one', 'ai-edited'],
		])
		expect(runs(next.doc, 1)).toEqual([['twxo', 'ai-edited']])
		expect(runs(next.doc.child(2), 0)).toEqual([
			['three', 'ai-edited'],
			[' typed', null],
		])
		// A scene break ends the span.
		expect(runs(next.doc, 4)).toEqual([['four', 'ai']])
	})

	test('an empty block or typed text at the boundary ends the span', () => {
		const ai = prov('ai')
		const doc = schema.node('doc', null, [
			schema.node('paragraph', null, [schema.text('one', [ai]), schema.text('.')]),
			schema.node('paragraph', null, [schema.text('two', [ai])]),
			schema.node('paragraph'),
			schema.node('paragraph', null, [schema.text('three', [ai])]),
		])
		const state = EditorState.create({ doc, plugins: [provenancePlugin()] })
		const next = typeAt(state, 8, 'x') // inside "two" (7 to 10)
		expect(runs(next.doc, 0)).toEqual([
			['one', 'ai'],
			['.', null],
		])
		expect(runs(next.doc, 1)).toEqual([['txwo', 'ai-edited']])
		expect(runs(next.doc, 3)).toEqual([['three', 'ai']])
	})
})
