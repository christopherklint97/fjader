// A happy-dom window installed as the global DOM, for the editor's unit tests (not imported by app
// code). Import it before anything that touches the DOM, and call removeTestDom after the file's
// tests so that later test files see no DOM.
import { Window } from 'happy-dom'

const window = new Window({ url: 'http://localhost/' })
const globals = globalThis as Record<string, unknown>
const previous = new Map<string, PropertyDescriptor | undefined>()
for (const key of [
	'window',
	'document',
	'Node',
	'Text',
	'Element',
	'HTMLElement',
	'MutationObserver',
	'ResizeObserver',
	'getComputedStyle',
	'requestAnimationFrame',
	'cancelAnimationFrame',
	'Event',
	'KeyboardEvent',
	'InputEvent',
	'FocusEvent',
	'ClipboardEvent',
	'DataTransfer',
	'getSelection',
]) {
	if (!(key in globals) || key === 'window' || key === 'document') {
		previous.set(key, Object.getOwnPropertyDescriptor(globals, key))
		const value = (window as unknown as Record<string, unknown>)[key]
		const isClass = typeof value === 'function' && /^[A-Z]/.test(key)
		globals[key] = typeof value === 'function' && !isClass ? value.bind(window) : value
	}
}

/** Puts back the globals as they were before this module installed the DOM. */
export function removeTestDom(): void {
	for (const [key, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globals, key, descriptor)
		else delete globals[key]
	}
	previous.clear()
}

export const testWindow = window
export const testDocument = window.document as unknown as Document
