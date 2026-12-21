import { expect, test } from 'bun:test'
import { startHash } from './last-project'

test('a start without a route opens the last project', () => {
	expect(startHash('', 'p 1')).toBe('#/p/p%201')
	expect(startHash('#', 'p1')).toBe('#/p/p1')
})

test('an explicit route, or no last project, is kept', () => {
	expect(startHash('#/', 'p1')).toBe('#/')
	expect(startHash('#/p/p2', 'p1')).toBe('#/p/p2')
	expect(startHash('', null)).toBe('')
})
