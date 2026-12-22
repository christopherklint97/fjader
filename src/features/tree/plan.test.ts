import { describe, expect, test } from 'bun:test'
import { childrenOf } from '../../model/tree'
import type { NodeRow } from '../../model/types'
import {
	collapsedByDefault,
	flatten,
	isNoop,
	isWithin,
	nextByLetter,
	placementFor,
	planKeyMove,
	positionOf,
	type TreeView,
	wordCounts,
	zoneAt,
} from './plan'

function row(
	id: string,
	kind: 'folder' | 'scene',
	parentId: string | null,
	ord: string,
	words = 0,
) {
	return {
		id,
		parentId,
		ord,
		kind,
		title: id,
		synopsis: '',
		status: 'none',
		labels: [],
		words,
		chars: 0,
		blocks: 1,
		createdAt: 0,
		updatedAt: 0,
		trashedAt: null,
	} satisfies NodeRow
}

// top: s0, A[a1, a2, B[b1]], C[], s9
const rows = [
	row('s0', 'scene', null, 'a0', 5),
	row('A', 'folder', null, 'a1'),
	row('a1', 'scene', 'A', 'a0', 10),
	row('a2', 'scene', 'A', 'a1', 20),
	row('B', 'folder', 'A', 'a2'),
	row('b1', 'scene', 'B', 'a0', 40),
	row('C', 'folder', null, 'a2'),
	row('s9', 'scene', null, 'a3', 1),
]
const map = new Map(rows.map((r) => [r.id, r]))
const tree: TreeView = { node: (id) => map.get(id), children: (p) => childrenOf(rows, p) }

/** Applies a placement to a copy of the tree and returns the order of every parent. */
function after(moving: string, to: { parentId: string | null; after: string | null }) {
	const next = rows.filter((r) => r.id !== moving)
	const siblings = childrenOf(next, to.parentId)
	const at = to.after === null ? 0 : siblings.findIndex((r) => r.id === to.after) + 1
	const order = [
		...siblings.slice(0, at).map((r) => r.id),
		moving,
		...siblings.slice(at).map((r) => r.id),
	]
	return order
}

describe('placementFor', () => {
	test('before, after and into a folder', () => {
		expect(placementFor(tree, 's9', 'a2', 'before')).toEqual({ parentId: 'A', after: 'a1' })
		expect(placementFor(tree, 's9', 'a1', 'before')).toEqual({ parentId: 'A', after: null })
		expect(placementFor(tree, 's9', 'a1', 'after')).toEqual({ parentId: 'A', after: 'a1' })
		expect(placementFor(tree, 's9', 'A', 'into')).toEqual({ parentId: 'A', after: 'B' })
		expect(placementFor(tree, 's9', 'A', 'start')).toEqual({ parentId: 'A', after: null })
		expect(placementFor(tree, 's9', 'C', 'into')).toEqual({ parentId: 'C', after: null })
		expect(
			after('s9', placementFor(tree, 's9', 'a2', 'before') ?? { parentId: null, after: null }),
		).toEqual(['a1', 's9', 'a2', 'B'])
	})

	test('3: a folder cannot go into itself or its descendants, and nothing goes into a scene', () => {
		for (const zone of ['before', 'after', 'into', 'start'] as const) {
			expect(placementFor(tree, 'A', 'A', zone)).toBeNull()
			expect(placementFor(tree, 'A', 'a1', zone)).toBeNull()
			expect(placementFor(tree, 'A', 'b1', zone)).toBeNull()
		}
		expect(placementFor(tree, 'A', 'C', 'into')).not.toBeNull()
		expect(placementFor(tree, 's0', 'a1', 'into')).toBeNull()
		expect(isWithin(tree, 'b1', 'A')).toBe(true)
		expect(isWithin(tree, 'A', 'b1')).toBe(false)
	})

	test('dropping next to the node itself leaves it where it is', () => {
		const before = placementFor(tree, 'a2', 'B', 'before')
		expect(before).toEqual({ parentId: 'A', after: 'a1' })
		expect(before && isNoop(tree, 'a2', before)).toBe(true)
		const into = placementFor(tree, 's0', 'A', 'into')
		expect(into && isNoop(tree, 's0', into)).toBe(false)
	})

	test('zones by position in the row', () => {
		expect(zoneAt('scene', 0.2, false)).toBe('before')
		expect(zoneAt('scene', 0.8, false)).toBe('after')
		expect(zoneAt('folder', 0.1, false)).toBe('before')
		expect(zoneAt('folder', 0.5, true)).toBe('into')
		expect(zoneAt('folder', 0.9, false)).toBe('after')
		expect(zoneAt('folder', 0.9, true)).toBe('start')
	})
})

describe('planKeyMove', () => {
	test('2: each key move puts the node where the equivalent drop would', () => {
		const result = (id: string, move: 'up' | 'down' | 'in' | 'out') => {
			const to = planKeyMove(tree, id, move)
			return to ? after(id, to) : null
		}
		expect(result('a2', 'up')).toEqual(['a2', 'a1', 'B'])
		expect(result('a1', 'down')).toEqual(['a2', 'a1', 'B'])
		expect(result('B', 'in')).toBeNull()
		expect(result('C', 'in')).toEqual(['a1', 'a2', 'B', 'C'])
		expect(result('a2', 'out')).toEqual(['s0', 'A', 'a2', 'C', 's9'])
		expect(result('b1', 'out')).toEqual(['a1', 'a2', 'B', 'b1'])
		// The drop of the same row on the same place gives the same answer.
		expect(planKeyMove(tree, 'a2', 'up')).toEqual(placementFor(tree, 'a2', 'a1', 'before'))
	})

	test('moves that go nowhere give null', () => {
		expect(planKeyMove(tree, 's0', 'up')).toBeNull()
		expect(planKeyMove(tree, 's9', 'down')).toBeNull()
		expect(planKeyMove(tree, 's0', 'out')).toBeNull()
		// The node above is a scene, not a folder.
		expect(planKeyMove(tree, 'a2', 'in')).toBeNull()
		expect(planKeyMove(tree, 's0', 'in')).toBeNull()
	})

	test('Alt+Right into the folder above puts the node last in it', () => {
		expect(planKeyMove(tree, 's9', 'in')).toEqual({ parentId: 'C', after: null })
		expect(planKeyMove(tree, 'C', 'in')).toEqual({ parentId: 'A', after: 'B' })
	})
})

describe('flatten and counts', () => {
	test('collapsed folders hide their children', () => {
		const all = flatten(tree, new Set()).map((r) => `${r.level}:${r.node.id}`)
		expect(all).toEqual(['1:s0', '1:A', '2:a1', '2:a2', '2:B', '3:b1', '1:C', '1:s9'])
		const some = flatten(tree, new Set(['A']))
		expect(some.map((r) => r.node.id)).toEqual(['s0', 'A', 'C', 's9'])
		expect(some[1]).toMatchObject({ expanded: false, hasChildren: true, position: 2, size: 4 })
		expect(some[2]).toMatchObject({ hasChildren: false, expanded: true })
	})

	test("a folder's count is the sum of its scenes", () => {
		const counts = wordCounts(tree, (id) => map.get(id)?.words ?? 0)
		expect(counts.get('A')).toBe(70)
		expect(counts.get('B')).toBe(40)
		expect(counts.get('C')).toBe(0)
		expect(counts.get('s9')).toBe(1)
	})

	test('a new tree opens with only the folder that holds the caret', () => {
		expect([...collapsedByDefault(tree, 'b1')].sort()).toEqual(['C'])
		expect([...collapsedByDefault(tree, null)].sort()).toEqual(['A', 'B', 'C'])
		expect([...collapsedByDefault(tree, 's0')].sort()).toEqual(['A', 'B', 'C'])
	})
})

describe('helpers', () => {
	test('type-ahead finds the next title and wraps', () => {
		const titles = ['Alpha', 'Beta', 'Bravo', 'Delta']
		expect(nextByLetter(titles, 0, 'b')).toBe(1)
		expect(nextByLetter(titles, 1, 'b')).toBe(2)
		expect(nextByLetter(titles, 2, 'b')).toBe(1)
		expect(nextByLetter(titles, 3, 'a')).toBe(0)
		expect(nextByLetter(titles, 0, 'z')).toBe(-1)
	})

	test('positionOf names the parent and the place among its siblings', () => {
		expect(positionOf(tree, 'a2')).toMatchObject({ position: 2, parent: { id: 'A' } })
		expect(positionOf(tree, 's9')).toMatchObject({ position: 4, parent: null })
	})
})
