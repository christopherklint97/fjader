import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { DOMParser, DOMSerializer, Fragment, type Node as PMNode } from 'prosemirror-model'
import { type Command, EditorState, NodeSelection, TextSelection } from 'prosemirror-state'
import { prose } from './prose'
import { GEN_1, kitchenSink } from './test-docs'

const schema = prose.schema
const window = new Window()
const document = window.document as unknown as Document

const p = (text = '') => schema.node('paragraph', null, text ? [schema.text(text)] : [])
const h = (level: number, text = '') =>
	schema.node('heading', { level }, text ? [schema.text(text)] : [])
const quote = (...children: PMNode[]) => schema.node('blockquote', null, children)
const hr = () => schema.node('scene_break')
const doc = (...blocks: PMNode[]) => schema.node('doc', null, blocks)

function parse(html: string): PMNode {
	const container = document.createElement('div')
	container.innerHTML = html
	return DOMParser.fromSchema(schema).parse(container as unknown as HTMLElement)
}

function serialize(node: PMNode): string {
	const fragment = DOMSerializer.fromSchema(schema).serializeFragment(node.content, { document })
	const container = document.createElement('div')
	container.appendChild(fragment as never)
	return container.innerHTML
}

/** A state with a caret (or a selection from..to) at document positions. */
function stateAt(d: PMNode, from: number, to = from): EditorState {
	return EditorState.create({ doc: d, selection: TextSelection.create(d, from, to) })
}

function run(command: Command, state: EditorState): EditorState | null {
	let next: EditorState | null = null
	const ok = command(state, (tr) => {
		next = state.apply(tr)
	})
	return ok ? (next ?? state) : null
}

const commandOf = (kind: string) => {
	const command = prose.blockCommands.find((c) => c.kind === kind)
	if (!command) throw new Error(kind)
	return command
}

describe('schema', () => {
	test('rejects a document with no blocks', () => {
		expect(() => schema.nodes.doc?.createChecked(null, Fragment.empty)).toThrow()
		expect(() => schema.nodeFromJSON({ type: 'doc', content: [] }).check()).toThrow()
	})

	test('rejects heading levels other than 1 to 3 and a provenance gen that is not a UUID', () => {
		expect(() => schema.nodes.heading?.create({ level: 4 })).toThrow()
		expect(() => schema.nodes.heading?.create({ level: 0 })).toThrow()
		expect(() => schema.mark('provenance', { origin: 'ai', gen: 'x' })).toThrow()
		expect(() => schema.mark('provenance', { origin: 'typed', gen: GEN_1 })).toThrow()
	})

	test('rejects a block quote containing a heading', () => {
		expect(() => schema.nodes.blockquote?.createChecked(null, [h(1, 'x')])).toThrow()
		expect(() =>
			schema
				.nodeFromJSON({
					type: 'doc',
					content: [{ type: 'blockquote', content: [{ type: 'heading', attrs: { level: 1 } }] }],
				})
				.check(),
		).toThrow()
	})

	test('accepts every node type and mark', () => {
		expect(() => kitchenSink().check()).not.toThrow()
		expect(Object.keys(schema.marks).sort()).toEqual(
			['em', 'provenance', 'strike', 'strong', 'underline'].sort(),
		)
	})
})

describe('DOM', () => {
	test('output: <p dir="auto">, <h3> to <h5>, <blockquote>, <hr>, provenance span', () => {
		const ai = schema.mark('provenance', { origin: 'ai', gen: GEN_1 })
		const html = serialize(
			doc(
				p('a'),
				h(1, 'b'),
				h(2, 'c'),
				h(3, 'd'),
				quote(p('e')),
				hr(),
				schema.node('paragraph', null, [schema.text('f', [ai])]),
			),
		)
		expect(html).toBe(
			'<p dir="auto">a</p><h3 dir="auto">b</h3><h4 dir="auto">c</h4><h5 dir="auto">d</h5>' +
				'<blockquote><p dir="auto">e</p></blockquote><hr>' +
				`<p dir="auto"><span data-prov="ai" data-gen="${GEN_1}">f</span></p>`,
		)
	})

	test('a provenance span is parsed inside data-fjader and is plain text outside', () => {
		const inside = parse(
			`<div data-fjader><p>a<span data-prov="ai" data-gen="${GEN_1}">b</span></p></div>`,
		)
		const marked = inside.firstChild?.child(1)
		expect(marked?.text).toBe('b')
		expect(marked?.marks.map((m) => m.toJSON())).toEqual([
			{ type: 'provenance', attrs: { origin: 'ai', gen: GEN_1 } },
		])

		const outside = parse(`<p>a<span data-prov="ai" data-gen="${GEN_1}">b</span></p>`)
		expect(outside.firstChild?.childCount).toBe(1)
		expect(outside.firstChild?.textContent).toBe('ab')
		expect(outside.firstChild?.firstChild?.marks).toEqual([])
	})

	test('a provenance span with an unknown origin or no gen is plain text', () => {
		const bad = parse(
			`<div data-fjader><p><span data-prov="human" data-gen="${GEN_1}">a</span><span data-prov="ai">b</span><span data-prov="ai" data-gen="x">c</span></p></div>`,
		)
		expect(bad.firstChild?.firstChild?.marks).toEqual([])
		expect(bad.firstChild?.textContent).toBe('abc')
	})

	test('the app own output round-trips through the parser', () => {
		const original = kitchenSink()
		const html = serialize(original)
		expect(parse(`<div data-fjader>${html}</div>`).eq(original)).toBe(true)
	})

	test('headings from elsewhere: <h1> to <h3> are levels 1 to 3', () => {
		const parsed = parse('<h1>a</h1><h2>b</h2><h3>c</h3><h6>d</h6>')
		const levels: number[] = []
		parsed.forEach((n) => {
			levels.push(n.attrs.level as number)
		})
		expect(levels).toEqual([1, 2, 3, 3])
	})

	test('formatting tags and styles', () => {
		const parsed = parse(
			'<p><i>a</i><b>b</b><u>c</u><s>d</s><span style="font-style: italic">e</span><span style="text-decoration: line-through">f</span></p>',
		)
		const names: string[][] = []
		parsed.firstChild?.forEach((n) => {
			names.push(n.marks.map((m) => m.type.name))
		})
		expect(names).toEqual([['em'], ['strong'], ['underline'], ['strike'], ['em'], ['strike']])
	})
})

describe('block commands', () => {
	test('one command per block kind, each with a label key', () => {
		expect(prose.blockCommands.map((c) => c.kind)).toEqual([
			'paragraph',
			'heading1',
			'heading2',
			'heading3',
			'blockquote',
			'scene_break',
		])
		for (const c of prose.blockCommands) expect(c.labelKey).toBe(`block.${c.kind}`)
	})

	test('heading sets the block and reports active', () => {
		const state = stateAt(doc(p('abc')), 2)
		const next = run(commandOf('heading2').apply, state)
		expect(next?.doc.eq(doc(h(2, 'abc')))).toBe(true)
		expect(commandOf('heading2').isActive(next as EditorState)).toBe(true)
		expect(commandOf('heading1').isActive(next as EditorState)).toBe(false)
		expect(commandOf('paragraph').isActive(next as EditorState)).toBe(false)
		const back = run(commandOf('paragraph').apply, next as EditorState)
		expect(back?.doc.eq(doc(p('abc')))).toBe(true)
	})

	test('heading in a block quote lifts the paragraph out first', () => {
		const state = stateAt(doc(quote(p('a'), p('b'))), 5)
		const next = run(commandOf('heading1').apply, state)
		expect(next?.doc.eq(doc(quote(p('a')), h(1, 'b')))).toBe(true)
	})

	test('block quote toggles', () => {
		const state = stateAt(doc(p('a'), h(1, 'b')), 2, 5)
		const wrapped = run(commandOf('blockquote').apply, state) as EditorState
		expect(wrapped.doc.eq(doc(quote(p('a'), p('b'))))).toBe(true)
		expect(commandOf('blockquote').isActive(wrapped)).toBe(true)
		const unwrapped = run(commandOf('blockquote').apply, wrapped) as EditorState
		expect(unwrapped.doc.eq(doc(p('a'), p('b')))).toBe(true)
		expect(commandOf('blockquote').isActive(unwrapped)).toBe(false)
		expect(commandOf('paragraph').isActive(unwrapped)).toBe(true)
	})

	test('heading over a quoted and a plain paragraph changes both', () => {
		const d = doc(quote(p('a')), p('b'))
		const next = run(commandOf('heading1').apply, stateAt(d, 2, 6))
		expect(next?.doc.eq(doc(h(1, 'a'), h(1, 'b')))).toBe(true)
	})

	test('heading over two block quotes lifts the selected paragraphs of both', () => {
		const d = doc(quote(p('a'), p('b')), p('c'), quote(p('d'), p('e')))
		// from the start of "b" (5) to the end of "d" (14)
		const next = run(commandOf('heading2').apply, stateAt(d, 5, 14))
		expect(next?.doc.eq(doc(quote(p('a')), h(2, 'b'), h(2, 'c'), h(2, 'd'), quote(p('e'))))).toBe(
			true,
		)
	})

	test('block quote over a mixed selection quotes all of it', () => {
		const d = doc(quote(p('a')), p('b'))
		const next = run(commandOf('blockquote').apply, stateAt(d, 2, 6)) as EditorState
		expect(next.doc.eq(doc(quote(p('a'), p('b'))))).toBe(true)
		expect(commandOf('blockquote').isActive(next)).toBe(true)
	})

	test('block quote across two quotes joins them', () => {
		const d = doc(quote(p('a')), h(1, 'b'), quote(p('c')))
		const next = run(commandOf('blockquote').apply, stateAt(d, 2, 10))
		expect(next?.doc.eq(doc(quote(p('a'), p('b'), p('c'))))).toBe(true)
	})

	test('block quote across a scene break quotes each side and leaves the break', () => {
		const d = doc(p('a'), hr(), p('b'), p('c'))
		const next = run(commandOf('blockquote').apply, stateAt(d, 1, 9))
		expect(next?.doc.eq(doc(quote(p('a')), hr(), quote(p('b'), p('c'))))).toBe(true)
	})

	test('block quote off over a selection across two quotes lifts both', () => {
		const d = doc(quote(p('a')), quote(p('b')))
		const next = run(commandOf('blockquote').apply, stateAt(d, 2, 7))
		expect(next?.doc.eq(doc(p('a'), p('b')))).toBe(true)
	})

	test('scene break is inserted after the caret block, never active', () => {
		const state = stateAt(doc(p('ab'), p('cd')), 2)
		const next = run(commandOf('scene_break').apply, state) as EditorState
		expect(next.doc.eq(doc(p('ab'), hr(), p('cd')))).toBe(true)
		expect(next.selection.from).toBe(6) // start of "cd"
		expect(commandOf('scene_break').isActive(next)).toBe(false)

		const atEnd = run(commandOf('scene_break').apply, stateAt(doc(p('ab')), 3)) as EditorState
		expect(atEnd.doc.eq(doc(p('ab'), hr(), p()))).toBe(true)
		expect(atEnd.selection.$from.parent.type.name).toBe('paragraph')

		const inQuote = run(commandOf('scene_break').apply, stateAt(doc(quote(p('a'), p('b'))), 2))
		expect(inQuote?.doc.eq(doc(quote(p('a'), p('b')), hr(), p()))).toBe(true)

		const d = doc(hr())
		const selected = EditorState.create({ doc: d, selection: NodeSelection.create(d, 0) })
		expect(run(commandOf('scene_break').apply, selected)?.doc.eq(doc(hr(), hr(), p()))).toBe(true)
	})
})

describe('keymap', () => {
	const key = (name: string) => {
		const command = prose.keymap[name]
		if (!command) throw new Error(name)
		return command
	}

	test('Enter splits the block', () => {
		const next = run(key('Enter'), stateAt(doc(p('abcd')), 3))
		expect(next?.doc.eq(doc(p('ab'), p('cd')))).toBe(true)
	})

	test('Enter at the start of a heading puts an empty paragraph before it', () => {
		const next = run(key('Enter'), stateAt(doc(p('x'), h(1, 'ab')), 4)) as EditorState
		expect(next.doc.eq(doc(p('x'), p(), h(1, 'ab')))).toBe(true)
		expect(next.selection.$from.parent.type.name).toBe('heading')
		expect(next.selection.$from.parentOffset).toBe(0)
	})

	test('Enter in a heading starts a paragraph', () => {
		const end = run(key('Enter'), stateAt(doc(h(1, 'ab')), 3))
		expect(end?.doc.eq(doc(h(1, 'ab'), p()))).toBe(true)
		const middle = run(key('Enter'), stateAt(doc(h(1, 'abcd')), 3))
		expect(middle?.doc.eq(doc(h(1, 'ab'), p('cd')))).toBe(true)
	})

	test('Enter in an empty paragraph of a block quote leaves the quote', () => {
		const next = run(key('Enter'), stateAt(doc(quote(p('a'), p())), 5))
		expect(next?.doc.eq(doc(quote(p('a')), p()))).toBe(true)
	})

	test('Backspace at the start of a heading turns it into a paragraph', () => {
		const next = run(key('Backspace'), stateAt(doc(p('x'), h(2, 'ab')), 4))
		expect(next?.doc.eq(doc(p('x'), p('ab')))).toBe(true)
	})

	test('Backspace at the start of a block quote turns its first paragraph into a paragraph', () => {
		const next = run(key('Backspace'), stateAt(doc(p('x'), quote(p('ab'), p('cd'))), 5))
		expect(next?.doc.eq(doc(p('x'), p('ab'), quote(p('cd'))))).toBe(true)
	})

	test('Backspace at the start of the scene does nothing (no key crosses scenes)', () => {
		expect(run(key('Backspace'), stateAt(doc(p('ab')), 1))).toBeNull()
		expect(run(key('Delete'), stateAt(doc(p('ab')), 3))).toBeNull()
	})
})

describe('estimateHeight', () => {
	test('follows the formula', () => {
		const layout = {
			contentWidth: 600,
			charWidth: 10,
			lineHeight: 24,
			blockGap: 12,
			scenePadding: 16,
		}
		// lines = ceil(1000 * 1.035 / 60) + ceil(5 / 2) = 18 + 3 = 21
		expect(prose.estimateHeight({ words: 0, chars: 1000, blocks: 5 }, layout)).toBe(
			2 * 16 + 21 * 24 + 5 * 12,
		)
		expect(prose.estimateHeight({ words: 0, chars: 0, blocks: 1 }, layout)).toBe(32 + 24 + 12)
	})
})
