// Whether the sidebar is shown. Wide screens keep it open or closed (remembered on the device);
// under 720 CSS px it is a sheet that starts closed.
import { useSyncExternalStore } from 'react'
import { isNarrow } from '../../platform/env'

const KEY = 'fjader.sidebar'

function readWide(): boolean {
	try {
		return localStorage.getItem(KEY) !== '0'
	} catch {
		return true
	}
}

let wide = readWide()
let sheet = false
const listeners = new Set<() => void>()
const emit = () => {
	for (const listener of [...listeners]) listener()
}

export function toggleSidebar(): void {
	if (isNarrow()) sheet = !sheet
	else {
		wide = !wide
		try {
			localStorage.setItem(KEY, wide ? '1' : '0')
		} catch {}
	}
	emit()
}

export function setSheetOpen(open: boolean): void {
	if (sheet === open) return
	sheet = open
	emit()
}

/** Whether the sidebar (wide) or the sheet (narrow) is open. */
export function useSidebarOpen(narrow: boolean): boolean {
	const snapshot = () => (narrow ? sheet : wide)
	return useSyncExternalStore(
		(fn) => {
			listeners.add(fn)
			return () => {
				listeners.delete(fn)
			}
		},
		snapshot,
		snapshot,
	)
}
