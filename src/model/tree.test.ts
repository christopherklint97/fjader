import { describe, expect, test } from 'bun:test'
import { childrenOf, isChapter, isInTrash, manuscriptOrder, pathOf } from './tree'
import type { NodeRow } from './types'

function row(
	id: string,
	parentId: string | null,
	ord: string,
	kind: NodeRow['kind'],
	trashedAt: number | null = null,
): NodeRow {
	return {
		id,
		parentId,
		ord,
		kind,
		title: id,
		synopsis: '',
		status: 'none',
		labels: [],
		words: 0,
		chars: 0,
		blocks: 1,
		createdAt: 0,
		updatedAt: 0,
		trashedAt,
	}
}

// part1 (a0)
//   ch2 (a1): s4 (a0), s3 (Zz)   -> ord puts s3 first
//   ch1 (a0): s1 (a0), s2 (a1, trashed)
// trashed folder (a2, trashed): s5
// s6 at the top level (a3)
// part2 (a1)
//   s7 (a0)
const rows: NodeRow[] = [
	row('s6', null, 'a3', 'scene'),
	row('part2', null, 'a1', 'folder'),
	row('s7', 'part2', 'a0', 'scene'),
	row('part1', null, 'a0', 'folder'),
	row('ch2', 'part1', 'a1', 'folder'),
	row('s4', 'ch2', 'a0', 'scene'),
	row('s3', 'ch2', 'Zz', 'scene'),
	row('ch1', 'part1', 'a0', 'folder'),
	row('s1', 'ch1', 'a0', 'scene'),
	row('s2', 'ch1', 'a1', 'scene', 5),
	row('bin', null, 'a2', 'folder', 9),
	row('s5', 'bin', 'a0', 'scene'),
]
const byId = new Map(rows.map((r) => [r.id, r]))

describe('tree', () => {
	test('manuscriptOrder skips trashed nodes and their descendants and orders by ord', () => {
		expect(manuscriptOrder(rows)).toEqual(['s1', 's3', 's4', 's7', 's6'])
	})

	test('ord is compared by code unit, not by locale', () => {
		const r = [
			row('x', null, 'a', 'scene'),
			row('y', null, 'Z', 'scene'),
			row('z', null, 'b', 'scene'),
		]
		expect(manuscriptOrder(r)).toEqual(['y', 'x', 'z'])
	})

	test('childrenOf returns live children sorted by ord', () => {
		expect(childrenOf(rows, null).map((r) => r.id)).toEqual(['part1', 'part2', 's6'])
		expect(childrenOf(rows, 'ch1').map((r) => r.id)).toEqual(['s1'])
		expect(childrenOf(rows, 'ch2').map((r) => r.id)).toEqual(['s3', 's4'])
	})

	test('pathOf lists the top-level ancestor first and the node last', () => {
		expect(pathOf(byId, 's4').map((r) => r.id)).toEqual(['part1', 'ch2', 's4'])
		expect(pathOf(byId, 's6').map((r) => r.id)).toEqual(['s6'])
		expect(pathOf(byId, 'missing')).toEqual([])
	})

	test('isChapter is true for a folder that directly contains a live scene', () => {
		expect(isChapter(rows, 'ch1')).toBe(true)
		expect(isChapter(rows, 'part1')).toBe(false)
		expect(isChapter(rows, 'part2')).toBe(true)
		const onlyTrashed = [row('f', null, 'a0', 'folder'), row('s', 'f', 'a0', 'scene', 1)]
		expect(isChapter(onlyTrashed, 'f')).toBe(false)
	})

	test('isInTrash is true for a trashed node or a node below one', () => {
		expect(isInTrash(byId, 's2')).toBe(true)
		expect(isInTrash(byId, 's5')).toBe(true)
		expect(isInTrash(byId, 'bin')).toBe(true)
		expect(isInTrash(byId, 's1')).toBe(false)
	})

	test('a cycle in damaged data does not hang', () => {
		const cyclic = [row('a', 'b', 'a0', 'folder'), row('b', 'a', 'a0', 'folder')]
		expect(manuscriptOrder(cyclic)).toEqual([])
		expect(pathOf(new Map(cyclic.map((r) => [r.id, r])), 'a').length).toBe(2)
	})
})
