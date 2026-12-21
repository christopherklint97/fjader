// Every Phase 1 keyboard shortcut in one table, so that packages built at the same time cannot
// claim the same keys. Only the ids are a contract; the default keys may change.
//
// A key combination is written as modifiers and a key joined with '+': Mod is Command on Apple
// platforms and Control elsewhere; Ctrl, Alt and Shift are those keys on every platform. The key
// is a letter, '.', 'Backslash', 'Left' or 'Right'.
import { useEffect, useRef } from 'react'
import { isApple } from './env'

export const shortcuts = {
	'app.save': ['Mod+S'],
	'edit.undo': ['Mod+Z'],
	'edit.redo': ['Mod+Shift+Z', 'Ctrl+Y'],
	'edit.selectAll': ['Mod+A'],
	'format.bold': ['Mod+B'],
	'format.italic': ['Mod+I'],
	'format.underline': ['Mod+U'],
	'format.strike': ['Mod+Shift+X'],
	'find.open': ['Mod+F'],
	'find.next': ['Mod+G'],
	'find.previous': ['Mod+Shift+G'],
	'find.replace': ['Mod+Alt+F'],
	'search.open': ['Mod+Shift+F'],
	'nav.quickOpen': ['Mod+K'],
	'nav.back': ['Ctrl+Alt+Left'],
	'nav.forward': ['Ctrl+Alt+Right'],
	'bookmark.toggle': ['Mod+D'],
	'snapshot.create': ['Mod+Shift+S'],
	'scene.new': ['Mod+Alt+N'],
	'scene.split': ['Mod+Alt+S'],
	'view.sidebar': ['Mod+Backslash'],
	'view.focus': ['Mod+.'],
	'view.split': ['Mod+Alt+Backslash'],
} as const satisfies Record<string, readonly string[]>

export type ShortcutId = keyof typeof shortcuts

interface Combo {
	ctrl: boolean
	meta: boolean
	alt: boolean
	shift: boolean
	key: string
}

/** Reads a combination such as 'Mod+Shift+Z' for one platform. */
export function parseCombo(text: string, apple: boolean): Combo {
	const parts = text.split('+')
	const key = parts.pop()
	if (!key) throw new Error(`shortcut "${text}" has no key`)
	const combo: Combo = { ctrl: false, meta: false, alt: false, shift: false, key }
	for (const part of parts) {
		if (part === 'Mod') {
			if (apple) combo.meta = true
			else combo.ctrl = true
		} else if (part === 'Ctrl') combo.ctrl = true
		else if (part === 'Alt') combo.alt = true
		else if (part === 'Shift') combo.shift = true
		else throw new Error(`shortcut "${text}" has an unknown modifier "${part}"`)
	}
	return combo
}

const CODES: Record<string, string> = {
	'.': 'Period',
	Backslash: 'Backslash',
	Left: 'ArrowLeft',
	Right: 'ArrowRight',
}

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

/** True when a keydown event is this combination. Letters match by the character the layout
 * produces; with Alt held (which changes the character on Apple keyboards) or for a key that is
 * not a plain letter, they match by physical key. */
export function matchesCombo(event: KeyLike, combo: Combo): boolean {
	if (
		event.ctrlKey !== combo.ctrl ||
		event.metaKey !== combo.meta ||
		event.altKey !== combo.alt ||
		event.shiftKey !== combo.shift
	) {
		return false
	}
	if (/^[A-Z]$/.test(combo.key)) {
		if (/^[a-z]$/i.test(event.key)) return event.key.toUpperCase() === combo.key
		return event.code === `Key${combo.key}`
	}
	const code = CODES[combo.key]
	return code !== undefined && (event.code === code || event.key === combo.key)
}

/** True when the event is any of the shortcut's combinations. */
export function matchesShortcut(event: KeyLike, id: ShortcutId, apple = isApple()): boolean {
	return shortcuts[id].some((text) => matchesCombo(event, parseCombo(text, apple)))
}

const KEY_LABELS: Record<string, string> = { Backslash: '\\', Left: '←', Right: '→' }

/** The first combination of a shortcut for menus and tooltips: '⌘K' on Apple platforms,
 * 'Ctrl+K' elsewhere. */
export function shortcutLabel(id: ShortcutId, apple = isApple()): string {
	const combo = parseCombo(shortcuts[id][0], apple)
	const key = KEY_LABELS[combo.key] ?? combo.key
	if (apple) {
		return `${combo.ctrl ? '⌃' : ''}${combo.alt ? '⌥' : ''}${combo.shift ? '⇧' : ''}${combo.meta ? '⌘' : ''}${key}`
	}
	const names = [combo.ctrl && 'Ctrl', combo.alt && 'Alt', combo.shift && 'Shift'].filter(Boolean)
	return [...names, key].join('+')
}

/** Calls handler on a keydown that matches the shortcut while enabled, and prevents the
 * browser's own action for it. */
export function useShortcut(id: ShortcutId, handler: () => void, enabled = true): void {
	const latest = useRef(handler)
	latest.current = handler
	useEffect(() => {
		if (!enabled) return
		const apple = isApple()
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing) return
			if (!matchesShortcut(event, id, apple)) return
			event.preventDefault()
			latest.current()
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [id, enabled])
}
