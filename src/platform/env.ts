// What the browser and device offer, behind small functions.
import { useSyncExternalStore } from 'react'

let storageCheck: Promise<boolean> | null = null

/** True when the origin private file system is present and usable. It is missing in Safari
 * private browsing, where the app cannot store projects (architecture.md section 2). */
export function storageAvailable(): Promise<boolean> {
	storageCheck ??= (async () => {
		try {
			if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return false
			await navigator.storage.getDirectory()
			return true
		} catch {
			return false
		}
	})()
	return storageCheck
}

function media(query: string): MediaQueryList | null {
	return typeof matchMedia === 'function' ? matchMedia(query) : null
}

/** True on a device whose main pointer is a finger. */
export function isTouch(): boolean {
	return (
		(media('(pointer: coarse)')?.matches ?? false) ||
		(typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
	)
}

/** True on macOS, iOS and iPadOS, where Mod means Command. */
export function isApple(): boolean {
	if (typeof navigator === 'undefined') return false
	const platform =
		(navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
		navigator.platform ??
		''
	return /mac|iphone|ipad|ipod|ios/i.test(platform)
}

/** The width under which the sidebar and panels become sheets (architecture.md section 15). */
export const NARROW_QUERY = '(max-width: 719.98px)'

/** True when the viewport is under 720 CSS px wide. */
export function isNarrow(): boolean {
	return media(NARROW_QUERY)?.matches ?? false
}

/** Calls fn with the new value whenever isNarrow() changes. Returns a function that stops it. */
export function subscribeNarrow(fn: (narrow: boolean) => void): () => void {
	const list = media(NARROW_QUERY)
	if (!list) return () => {}
	const listener = (event: MediaQueryListEvent) => fn(event.matches)
	list.addEventListener('change', listener)
	return () => list.removeEventListener('change', listener)
}

/** isNarrow() as React state. */
export function useNarrow(): boolean {
	return useSyncExternalStore(subscribeNarrow, isNarrow, () => false)
}
