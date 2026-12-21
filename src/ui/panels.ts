// The side panel shows one feature at a time; features open it by name.
import { useSyncExternalStore } from 'react'

export type PanelName = 'search' | 'snapshots'

let current: PanelName | null = null
const listeners = new Set<(name: PanelName | null) => void>()

/** Opens a panel, replacing the one that is open; null closes it. */
export function openPanel(name: PanelName | null): void {
	if (name === current) return
	current = name
	for (const listener of listeners) listener(name)
}

export function currentPanel(): PanelName | null {
	return current
}

export function subscribePanel(fn: (name: PanelName | null) => void): () => void {
	listeners.add(fn)
	return () => {
		listeners.delete(fn)
	}
}

/** currentPanel() as React state. */
export function usePanel(): PanelName | null {
	return useSyncExternalStore(subscribePanel, currentPanel, currentPanel)
}
