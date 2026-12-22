import { describe, expect, test } from 'bun:test'
import { type Change, compareTexts } from './compare'

const paragraphs = (n: number, tag = 'p') => Array.from({ length: n }, (_, i) => `${tag}${i} text.`)

describe('compareTexts', () => {
	test('8: a word added in the middle of one paragraph is one added word; the rest collapses', () => {
		const before = [...paragraphs(3, 'a'), 'The quick fox jumps.', ...paragraphs(2, 'b')]
		const after = [...paragraphs(3, 'a'), 'The quick brown fox jumps.', ...paragraphs(2, 'b')]
		const changes = compareTexts(before.join('\n'), after.join('\n'))
		expect(changes.map((c) => c.kind)).toEqual(['skipped', 'paragraph', 'skipped'])
		expect(changes[0]).toEqual({ kind: 'skipped', paragraphs: 3 })
		expect(changes[2]).toEqual({ kind: 'skipped', paragraphs: 2 })
		const paragraph = changes[1] as Extract<Change, { kind: 'paragraph' }>
		expect(paragraph.change).toBe('changed')
		const added = paragraph.parts.filter((p) => p.kind === 'added')
		expect(added.map((p) => p.text.trim())).toEqual(['brown'])
		expect(paragraph.parts.some((p) => p.kind === 'removed')).toBe(false)
		// The parts read back as the two versions.
		expect(
			paragraph.parts
				.filter((p) => p.kind !== 'added')
				.map((p) => p.text)
				.join(''),
		).toBe('The quick fox jumps.')
		expect(
			paragraph.parts
				.filter((p) => p.kind !== 'removed')
				.map((p) => p.text)
				.join(''),
		).toBe('The quick brown fox jumps.')
	})

	test('identical texts give no paragraph changes', () => {
		expect(compareTexts('a\nb', 'a\nb')).toEqual([{ kind: 'skipped', paragraphs: 2 }])
		expect(compareTexts('', '')).toEqual([{ kind: 'skipped', paragraphs: 1 }])
	})

	test('whole paragraphs added and removed', () => {
		const changes = compareTexts('one\ntwo\nthree', 'one\nthree\nfour')
		expect(changes).toEqual([
			{ kind: 'skipped', paragraphs: 1 },
			{ kind: 'paragraph', change: 'removed', parts: [{ kind: 'removed', text: 'two' }] },
			{ kind: 'skipped', paragraphs: 1 },
			{ kind: 'paragraph', change: 'added', parts: [{ kind: 'added', text: 'four' }] },
		])
	})

	test('a rewritten paragraph shows removed and added words', () => {
		const [change] = compareTexts('The old house stood.', 'The new house stood.')
		const parts = (change as Extract<Change, { kind: 'paragraph' }>).parts
		expect(parts.filter((p) => p.kind === 'removed').map((p) => p.text.trim())).toEqual(['old'])
		expect(parts.filter((p) => p.kind === 'added').map((p) => p.text.trim())).toEqual(['new'])
	})

	test('more edits than the limit fall back to the paragraph removed and added', () => {
		const before = Array.from({ length: 3000 }, (_, i) => `a${i}`).join(' ')
		const after = Array.from({ length: 3000 }, (_, i) => `b${i}`).join(' ')
		const [change] = compareTexts(before, after)
		expect((change as Extract<Change, { kind: 'paragraph' }>).parts).toEqual([
			{ kind: 'removed', text: before },
			{ kind: 'added', text: after },
		])
	})
})
