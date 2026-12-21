import { describe, expect, test } from 'bun:test'
import { en } from './en'
import { t } from './index'

describe('t', () => {
	test('returns the catalogue message', () => {
		expect(t('app.name')).toBe('Fjäder')
		expect(t('library.heading')).toBe(en['library.heading'])
	})

	test('replaces {name} with params', () => {
		expect(t('library.restored', { title: 'Roman' })).toBe('Restored “Roman”')
	})

	test('leaves a placeholder without a param as it is', () => {
		expect(t('library.restored', {})).toBe('Restored “{title}”')
	})

	test('a missing key is a type error', () => {
		// @ts-expect-error: not in the catalogue; `bun run typecheck` fails if this line compiles.
		expect(t('no.such.key')).toBeUndefined()
	})
})
