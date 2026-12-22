// The Navigator (architecture.md section 7): the current position, the history of earlier
// positions, and the request to go somewhere. The current position is stored in
// meta.last_position two seconds after it last changed and when the page is hidden.
import type { GoOptions, Position } from '../model/types'
import type { Navigator } from './types'

export const HISTORY_LIMIT = 50
export const SAVE_DELAY_MS = 2000

export interface NavigatorDeps {
	initial: Position | null
	save(pos: Position): Promise<void>
	saveDelayMs?: number
}

export interface ProjectNavigator extends Navigator {
	/** Stores the current position now if it changed since it was last stored. */
	flush(): Promise<void>
	destroy(): void
}

const same = (a: Position | null, b: Position | null) =>
	a === b || (a !== null && b !== null && a.sceneId === b.sceneId && a.offset === b.offset)

export function createNavigator(deps: NavigatorDeps): ProjectNavigator {
	let current: Position | null = deps.initial
	let saved: Position | null = deps.initial
	let back: Position[] = []
	let forward: Position[] = []
	let timer: ReturnType<typeof setTimeout> | null = null
	const goListeners = new Set<(pos: Position, opts?: GoOptions) => void>()
	const listeners = new Set<() => void>()
	const syncListeners = new Set<() => void>()
	const delay = deps.saveDelayMs ?? SAVE_DELAY_MS

	const notify = () => {
		for (const listener of [...listeners]) listener()
	}

	const flush = async () => {
		if (timer) clearTimeout(timer)
		timer = null
		const pos = current
		if (pos === null || same(pos, saved)) return
		saved = pos
		try {
			await deps.save(pos)
		} catch (error) {
			saved = null
			throw error
		}
	}

	const schedule = () => {
		if (timer) clearTimeout(timer)
		timer = setTimeout(() => {
			flush().catch(() => {})
		}, delay)
	}

	const pushBack = (pos: Position) => {
		back.push(pos)
		if (back.length > HISTORY_LIMIT) back = back.slice(-HISTORY_LIMIT)
	}
	const go = (pos: Position, opts?: GoOptions) => {
		current = pos
		schedule()
		for (const listener of [...goListeners]) listener(pos, opts)
		notify()
	}

	return {
		current: () => current,

		report(_paneId, pos) {
			if (same(pos, current)) return
			const moved = pos.sceneId !== current?.sceneId
			current = pos
			schedule()
			// Whoever shows the current scene (the snapshots panel) follows the caret into another.
			if (moved) notify()
		},

		goTo(pos, opts) {
			if (current) pushBack(current)
			forward = []
			go(pos, opts)
		},

		back() {
			const target = back.pop()
			if (!target) return
			if (current) {
				forward.push(current)
				if (forward.length > HISTORY_LIMIT) forward = forward.slice(-HISTORY_LIMIT)
			}
			go(target)
		},

		forward() {
			const target = forward.pop()
			if (!target) return
			if (current) pushBack(current)
			go(target)
		},

		canGoBack: () => back.length > 0,
		canGoForward: () => forward.length > 0,

		onGo(listener) {
			goListeners.add(listener)
			return () => {
				goListeners.delete(listener)
			}
		},

		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},

		sync() {
			for (const listener of [...syncListeners]) listener()
		},

		onSync(listener) {
			syncListeners.add(listener)
			return () => {
				syncListeners.delete(listener)
			}
		},

		flush,

		destroy() {
			if (timer) clearTimeout(timer)
			timer = null
			goListeners.clear()
			syncListeners.clear()
			listeners.clear()
		},
	}
}
