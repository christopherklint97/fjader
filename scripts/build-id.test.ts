import { describe, expect, test } from 'bun:test'
import { buildIdFrom } from './build-id'

const now = new Date('2026-12-21T20:48:05.123Z')
const hash = '0123456789abcdef0123456789abcdef01234567'

describe('buildIdFrom', () => {
	test('a clean tree gives the 7-character commit hash', () => {
		expect(buildIdFrom({ env: undefined, hash, dirty: false, now })).toBe('0123456')
	})

	test('a dirty tree adds a time suffix', () => {
		expect(buildIdFrom({ env: undefined, hash, dirty: true, now })).toBe('0123456-20261221T204805Z')
	})

	test('FJADER_BUILD_ID wins over git', () => {
		expect(buildIdFrom({ env: 'abcdef0', hash, dirty: true, now })).toBe('abcdef0')
	})

	test('an empty FJADER_BUILD_ID is ignored', () => {
		expect(buildIdFrom({ env: ' ', hash, dirty: false, now })).toBe('0123456')
	})

	test('no git and no environment variable still gives an id', () => {
		expect(buildIdFrom({ env: undefined, hash: null, dirty: false, now })).toBe(
			'dev-20261221T204805Z',
		)
	})

	test('an id that would break HTML or a cache name is rejected', () => {
		expect(() => buildIdFrom({ env: '"><script>', hash, dirty: false, now })).toThrow()
	})
})
