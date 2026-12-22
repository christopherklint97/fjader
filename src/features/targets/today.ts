// Today's words (docs/specs/12-word-targets.md): the manuscript's live total minus its total when
// the day's first change was made. Storage keeps that start in daily_words; this asks it again when
// the device's local date has moved on while the project is open.
import type { StorageClient } from '../../storage/protocol'
import { localDay } from '../../storage/worker/env'

export interface DayRow {
	day: string
	startWords: number
}

/** Words written today; negative when more was deleted than written. */
export function todayWords(liveTotal: number, row: { startWords: number }): number {
	return liveTotal - row.startWords
}

/** After a failed request, how long the tracker waits before it asks again. */
export const RETRY_MS = 10_000

export interface TodayTracker {
	/** Today's row, or null until storage has answered. */
	row(): DayRow | null
	/** Asks storage again when the local date is no longer the row's day. Call it on a change. */
	check(): void
	subscribe(listener: () => void): () => void
	destroy(): void
}

export function createTodayTracker(deps: {
	storage: Pick<StorageClient, 'wordsToday'>
	now?: () => number
}): TodayTracker {
	const now = deps.now ?? Date.now
	const listeners = new Set<() => void>()
	let current: DayRow | null = null
	let asking: string | null = null // the day a request is out for
	let failedAt = Number.NEGATIVE_INFINITY
	let destroyed = false

	const ask = (day: string) => {
		asking = day
		deps.storage.wordsToday().then(
			(answer) => {
				if (destroyed || asking !== day) return
				asking = null
				// Storage reads the clock itself: across midnight its answer can be for another day
				// than the device's now. Only an answer for the current local day is kept; one for a
				// day the clock has moved back to (flying west, a corrected clock) is.
				if (answer.day !== localDay(now())) return
				current = { day: answer.day, startWords: answer.startWords }
				for (const listener of listeners) listener()
			},
			() => {
				if (asking === day) asking = null
				failedAt = now()
			},
		)
	}

	const check = () => {
		if (destroyed) return
		const day = localDay(now())
		if (current?.day === day || asking === day) return
		if (now() - failedAt < RETRY_MS) return
		ask(day)
	}

	check()
	return {
		row: () => current,
		check,
		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		destroy() {
			destroyed = true
			listeners.clear()
		},
	}
}
