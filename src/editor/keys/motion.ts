// The movement keys and what each moves by (docs/specs/07-cross-scene-editing.md, "Caret
// movement"). The pane lets the browser move inside a scene and handles a key itself only where
// the movement leaves the scene, or when a selection spans scenes.
import type { Node as PMNode } from 'prosemirror-model'
import { offsetAtPos, plainText, posAtOffset } from '../../model/text'

export type Unit = 'char' | 'word' | 'line' | 'lineboundary' | 'page' | 'document'

export interface Motion {
	unit: Unit
	dir: 1 | -1
	/** Shift: the selection's head moves and its anchor stays. */
	extend: boolean
}

interface KeyLike {
	key: string
	shiftKey: boolean
	altKey: boolean
	ctrlKey: boolean
	metaKey: boolean
}

/** The movement a key press asks for, or null when it is not a movement key (or one the pane
 * leaves to the browser everywhere, as paragraph movement). */
export function motionOf(event: KeyLike, apple: boolean): Motion | null {
	const { key, altKey: alt, ctrlKey: ctrl, metaKey: meta, shiftKey: extend } = event
	const dir: 1 | -1 =
		key === 'ArrowRight' || key === 'ArrowDown' || key === 'End' || key === 'PageDown' ? 1 : -1
	const motion = (unit: Unit): Motion => ({ unit, dir, extend })
	if (key === 'PageUp' || key === 'PageDown') return alt || ctrl || meta ? null : motion('page')
	if (apple) {
		if (key === 'ArrowLeft' || key === 'ArrowRight') {
			if (ctrl) return null
			if (meta) return alt ? null : motion('lineboundary')
			return motion(alt ? 'word' : 'char')
		}
		if (key === 'ArrowUp' || key === 'ArrowDown') {
			if (ctrl || alt) return null
			return motion(meta ? 'document' : 'line')
		}
		if (key === 'Home' || key === 'End') return alt || ctrl || meta ? null : motion('document')
		return null
	}
	if (meta) return null
	if (key === 'ArrowLeft' || key === 'ArrowRight') {
		if (alt) return null
		return motion(ctrl ? 'word' : 'char')
	}
	if (key === 'ArrowUp' || key === 'ArrowDown') return alt || ctrl ? null : motion('line')
	if (key === 'Home' || key === 'End')
		return alt ? null : motion(ctrl ? 'document' : 'lineboundary')
	return null
}

const WORD = /[\p{L}\p{N}\p{M}_'’]/u

/** The position one word away in doc, as word movement goes: forward to the end of the next
 * word, backward to the start of the previous one. Null when no word is left in that direction
 * (the movement leaves the scene). */
export function wordStep(doc: PMNode, pos: number, dir: 1 | -1): number | null {
	const text = plainText(doc)
	let i = offsetAtPos(doc, pos)
	if (dir > 0) {
		while (i < text.length && !WORD.test(text[i] as string)) i++
		if (i >= text.length) return null
		while (i < text.length && WORD.test(text[i] as string)) i++
	} else {
		while (i > 0 && !WORD.test(text[i - 1] as string)) i--
		if (i <= 0) return null
		while (i > 0 && WORD.test(text[i - 1] as string)) i--
	}
	return posAtOffset(doc, i)
}
