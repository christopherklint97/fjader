import { describe, expect, test } from 'bun:test'
import { matchesShortcut, parseCombo, type ShortcutId, shortcutLabel, shortcuts } from './shortcuts'

const key = (
	k: string,
	code: string,
	mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {},
) => ({ key: k, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

describe('shortcut table', () => {
	test('every combination parses on both platforms', () => {
		for (const [id, combos] of Object.entries(shortcuts)) {
			for (const combo of combos) {
				expect(() => parseCombo(combo, true), id).not.toThrow()
				expect(() => parseCombo(combo, false), id).not.toThrow()
			}
		}
	})

	test('no two shortcuts share a combination', () => {
		for (const apple of [true, false]) {
			const seen = new Map<string, string>()
			for (const [id, combos] of Object.entries(shortcuts)) {
				for (const combo of combos) {
					const parsed = JSON.stringify(parseCombo(combo, apple))
					expect(seen.get(parsed), `${id} and ${seen.get(parsed)}`).toBeUndefined()
					seen.set(parsed, id)
				}
			}
		}
	})
})

describe('matchesShortcut', () => {
	test('Mod is Command on Apple platforms and Control elsewhere', () => {
		expect(matchesShortcut(key('k', 'KeyK', { metaKey: true }), 'nav.quickOpen', true)).toBe(true)
		expect(matchesShortcut(key('k', 'KeyK', { ctrlKey: true }), 'nav.quickOpen', true)).toBe(false)
		expect(matchesShortcut(key('k', 'KeyK', { ctrlKey: true }), 'nav.quickOpen', false)).toBe(true)
	})

	test('modifiers must match exactly', () => {
		const shiftZ = key('Z', 'KeyZ', { ctrlKey: true, shiftKey: true })
		expect(matchesShortcut(shiftZ, 'edit.undo', false)).toBe(false)
		expect(matchesShortcut(shiftZ, 'edit.redo', false)).toBe(true)
		expect(matchesShortcut(key('y', 'KeyY', { ctrlKey: true }), 'edit.redo', false)).toBe(true)
	})

	test('letters follow the keyboard layout, Alt combinations the physical key', () => {
		// AZERTY: the key labelled A is where QWERTY has Q.
		expect(matchesShortcut(key('a', 'KeyQ', { ctrlKey: true }), 'edit.selectAll', false)).toBe(true)
		expect(matchesShortcut(key('q', 'KeyA', { ctrlKey: true }), 'edit.selectAll', false)).toBe(
			false,
		)
		// Option+N on a Mac produces a dead key, not 'n'.
		const optN = key('Dead', 'KeyN', { metaKey: true, altKey: true })
		expect(matchesShortcut(optN, 'scene.new', true)).toBe(true)
	})

	test('named keys', () => {
		const back = key('ArrowLeft', 'ArrowLeft', { ctrlKey: true, altKey: true })
		expect(matchesShortcut(back, 'nav.back', true)).toBe(true)
		expect(matchesShortcut(key('\\', 'Backslash', { ctrlKey: true }), 'view.sidebar', false)).toBe(
			true,
		)
		expect(matchesShortcut(key('.', 'Period', { metaKey: true }), 'view.focus', true)).toBe(true)
	})
})

describe('shortcutLabel', () => {
	const cases: [ShortcutId, string, string][] = [
		['nav.quickOpen', '⌘K', 'Ctrl+K'],
		['edit.redo', '⇧⌘Z', 'Ctrl+Shift+Z'],
		['scene.new', '⌥⌘N', 'Ctrl+Alt+N'],
		['nav.back', '⌃⌥←', 'Ctrl+Alt+←'],
		['view.sidebar', '⌘\\', 'Ctrl+\\'],
	]
	for (const [id, apple, other] of cases) {
		test(id, () => {
			expect(shortcutLabel(id, true)).toBe(apple)
			expect(shortcutLabel(id, false)).toBe(other)
		})
	}
})
