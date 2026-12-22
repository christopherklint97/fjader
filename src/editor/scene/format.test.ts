import { describe, expect, test } from 'bun:test'
import type { Node as PMNode } from 'prosemirror-model'
import { EditorState, TextSelection } from 'prosemirror-state'
import { prose } from '../../model/prose'
import type { EditorCommand } from '../types'
import { commandFor, formatStateOf } from './format'

const schema = prose.schema
const p = (...content: (string | PMNode)[]) =>
	schema.node(
		'paragraph',
		null,
		content.map((c) => (typeof c === 'string' ? schema.text(c) : c)),
	)
const h = (level: number, text: string) => schema.node('heading', { level }, [schema.text(text)])
const quote = (...children: PMNode[]) => schema.node('blockquote', null, children)
const doc = (...blocks: PMNode[]) => schema.node('doc', null, blocks)
const marked = (text: string, ...names: string[]) =>
	schema.text(
		text,
		names.map((n) => schema.mark(n)),
	)

function stateOf(node: PMNode, from: number, to = from): EditorState {
	return EditorState.create({
		doc: node,
		selection: TextSelection.create(node, from, to),
	})
}

function run(state: EditorState, command: EditorCommand): { applied: boolean; doc: PMNode } {
	let next = state
	const cmd = commandFor(prose, command)
	if (!cmd) throw new Error(`no command for ${command}`)
	const applied = cmd(state, (tr) => {
		next = state.apply(tr)
	})
	return { applied, doc: next.doc }
}

describe('run applies each command to the selection (criterion 6)', () => {
	const base = doc(p('one two three'))
	const marks = [
		['toggleEm', 'em'],
		['toggleStrong', 'strong'],
		['toggleUnderline', 'underline'],
		['toggleStrike', 'strike'],
	] as const
	for (const [command, mark] of marks) {
		test(`${command} marks the selected text`, () => {
			const { applied, doc: next } = run(stateOf(base, 5, 8), command)
			expect(applied).toBe(true)
			expect(next.eq(doc(p('one ', marked('two', mark), ' three')))).toBe(true)
			// Toggling again removes it.
			const again = run(stateOf(next, 5, 8), command)
			expect(again.doc.eq(base)).toBe(true)
		})
	}

	test('setHeading1 to setHeading3 and setParagraph change the block', () => {
		for (const [command, level] of [
			['setHeading1', 1],
			['setHeading2', 2],
			['setHeading3', 3],
		] as const) {
			const { applied, doc: next } = run(stateOf(base, 3), command)
			expect(applied).toBe(true)
			expect(next.eq(doc(h(level, 'one two three')))).toBe(true)
			expect(run(stateOf(next, 3), 'setParagraph').doc.eq(base)).toBe(true)
		}
	})

	test('toggleBlockquote wraps and unwraps', () => {
		const { applied, doc: next } = run(stateOf(base, 3), 'toggleBlockquote')
		expect(applied).toBe(true)
		expect(next.eq(doc(quote(p('one two three'))))).toBe(true)
		expect(run(stateOf(next, 4), 'toggleBlockquote').doc.eq(base)).toBe(true)
	})

	test('insertSceneBreak inserts a break after the block and a paragraph to type in', () => {
		const { applied, doc: next } = run(stateOf(base, 3), 'insertSceneBreak')
		expect(applied).toBe(true)
		expect(next.eq(doc(p('one two three'), schema.node('scene_break'), p()))).toBe(true)
	})
})

describe('formatStateOf reflects the selection (criterion 6)', () => {
	const sample = doc(
		p('plain ', marked('bold', 'strong'), ' ', marked('both', 'em', 'underline', 'strike')),
		h(2, 'Title'),
		quote(p('quoted')),
	)

	test('marks at the caret and over a range', () => {
		expect(formatStateOf(prose, stateOf(sample, 9), true).marks).toEqual({
			em: false,
			strong: true,
			underline: false,
			strike: false,
		})
		expect(formatStateOf(prose, stateOf(sample, 13, 16), true).marks).toEqual({
			em: true,
			strong: false,
			underline: true,
			strike: true,
		})
	})

	test('the block kind, and mixed across kinds', () => {
		expect(formatStateOf(prose, stateOf(sample, 2), true).block).toBe('paragraph')
		const title = sample.child(0).nodeSize + 2
		expect(formatStateOf(prose, stateOf(sample, title), true).block).toBe('heading2')
		const quoted = sample.child(0).nodeSize + sample.child(1).nodeSize + 3
		expect(formatStateOf(prose, stateOf(sample, quoted), true).block).toBe('blockquote')
		expect(formatStateOf(prose, stateOf(sample, 2, title), true).block).toBe('mixed')
	})

	test('without a scene: nothing active and canEdit false', () => {
		const state = formatStateOf(prose, null, false)
		expect(state.canEdit).toBe(false)
		expect(state.block).toBe('mixed')
		expect(Object.values(state.marks).some(Boolean)).toBe(false)
	})
})
