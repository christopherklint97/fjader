// The on-screen keyboard (architecture.md section 15): how much of the layout viewport's bottom it
// covers, read from `visualViewport`. Untested on a device; every workaround for the keyboard
// belongs in this file (section 17).

/** The height in CSS px that the on-screen keyboard (or anything else that shrinks the visual
 * viewport from below) covers at the bottom of the layout viewport. 0 without visualViewport. */
export function keyboardInset(): number {
	if (typeof window === 'undefined' || !window.visualViewport) return 0
	const viewport = window.visualViewport
	const covered = window.innerHeight - viewport.height - viewport.offsetTop
	// Pinch zoom also shrinks the visual viewport; a sliver under one line is not a keyboard.
	return covered > 40 ? Math.round(covered) : 0
}

/** Calls listener with the new inset whenever it changes. Returns a function that stops it. */
export function subscribeKeyboard(listener: (inset: number) => void): () => void {
	if (typeof window === 'undefined' || !window.visualViewport) return () => {}
	const viewport = window.visualViewport
	let last = keyboardInset()
	const check = () => {
		const inset = keyboardInset()
		if (inset === last) return
		last = inset
		listener(inset)
	}
	viewport.addEventListener('resize', check)
	viewport.addEventListener('scroll', check)
	return () => {
		viewport.removeEventListener('resize', check)
		viewport.removeEventListener('scroll', check)
	}
}
