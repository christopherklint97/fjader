import { expect, test } from 'bun:test'
import { parseRoute, routeHref } from './route'

test('parseRoute', () => {
	expect(parseRoute('')).toEqual({ screen: 'library' })
	expect(parseRoute('#/')).toEqual({ screen: 'library' })
	expect(parseRoute('#/p/abc123')).toEqual({ screen: 'project', projectId: 'abc123' })
	expect(parseRoute('#/p/abc123/')).toEqual({ screen: 'project', projectId: 'abc123' })
	expect(parseRoute('#/p/')).toEqual({ screen: 'library' })
	expect(parseRoute('#/p/a/b')).toEqual({ screen: 'library' })
	expect(parseRoute('#/p/%E0%A4%A')).toEqual({ screen: 'library' })
	expect(parseRoute('#/elsewhere')).toEqual({ screen: 'library' })
})

test('routeHref round-trips', () => {
	const route = { screen: 'project', projectId: 'a b/ä' } as const
	expect(parseRoute(routeHref(route))).toEqual(route)
	expect(routeHref({ screen: 'library' })).toBe('#/')
})
