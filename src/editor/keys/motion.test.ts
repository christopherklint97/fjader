// Steps of the movement keys inside a scene (docs/specs/07-cross-scene-editing.md, "Caret
// movement").
import { describe, expect, test } from 'bun:test'
import { prose } from '../../model/prose'
import { charStep, wordStep } from './motion'

const schema = prose.schema
const doc = (text: string) =>
	schema.node('doc', null, [schema.node('paragraph', null, text ? schema.text(text) : undefined)])

describe('charStep', () => {
	test('steps over an emoji, a flag and a letter with its accent whole', () => {
		const text = 'a😀🇸🇪e\u0301b'
		const d = doc(text)
		const stops: number[] = []
		for (let pos: number | null = 1; pos !== null; pos = charStep(d, pos, 1)) stops.push(pos - 1)
		expect(stops).toEqual([0, 1, 3, 7, 9, 10])
		const back: number[] = []
		for (let pos: number | null = 11; pos !== null; pos = charStep(d, pos, -1)) back.push(pos - 1)
		expect(back).toEqual([10, 9, 7, 3, 1, 0])
	})

	test('null at the edges of the block', () => {
		const d = doc('ab')
		expect(charStep(d, 1, -1)).toBeNull()
		expect(charStep(d, 3, 1)).toBeNull()
		expect(charStep(doc(''), 1, 1)).toBeNull()
	})
})

describe('wordStep', () => {
	test('never stops inside an emoji', () => {
		// A heart with its variation selector; a rainbow flag (flag, selector, joiner, rainbow).
		const heart = 'ab \u2764\ufe0f'
		const d = doc(heart)
		expect(wordStep(d, 1 + heart.length, -1)).toBe(1 + 3)
		const flag = '\u{1f3f3}\ufe0f\u200d\u{1f308} ab'
		const f = doc(flag)
		expect(wordStep(f, 1, 1)).toBe(1 + '\u{1f3f3}\ufe0f\u200d\u{1f308}'.length)
		expect(wordStep(f, 1 + flag.length, -1)).toBe(1 + flag.length - 2)
	})

	test('words as before', () => {
		const d = doc('one two')
		expect(wordStep(d, 1, 1)).toBe(4)
		expect(wordStep(d, 8, -1)).toBe(5)
		expect(wordStep(d, 8, 1)).toBeNull()
	})
})
