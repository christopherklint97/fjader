// How the indicator follows the project without slowing typing (docs/specs/12-word-targets.md,
// "Performance budgets"): the total is read from ProjectStore.totalWords() at most four times a
// second, and a selection is counted only once it has been stable for 200 ms.
import type { EditorPane, ProjectSelection } from '../../editor/types'
import type { ProjectStore } from '../../project/types'
import { isEmptySelection } from './selection'

/** The indicator redraws at most this often (four times a second). */
export const UPDATE_MS = 250
/** A selection is counted once it has not changed for this long. */
export const SELECTION_STABLE_MS = 200

/** Calls onTotal with store.totalWords() now, and after changes at most once per `ms`. Returns
 * the function that stops it. */
export function watchTotal(
	store: Pick<ProjectStore, 'subscribe' | 'totalWords'>,
	onTotal: (total: number) => void,
	ms = UPDATE_MS,
): () => void {
	let timer: ReturnType<typeof setTimeout> | null = null
	let last = Number.NEGATIVE_INFINITY
	const update = () => {
		timer = null
		last = performance.now()
		onTotal(store.totalWords())
	}
	const stop = store.subscribe(() => {
		if (timer !== null) return
		timer = setTimeout(update, Math.max(0, last + ms - performance.now()))
	})
	update()
	return () => {
		stop()
		if (timer !== null) clearTimeout(timer)
		timer = null
	}
}

/** Calls onCount with count(selection) once a non-empty selection has been stable for `ms`, and
 * with null at once when the selection becomes empty. Returns the function that stops it. */
export function watchSelection(
	pane: Pick<EditorPane, 'subscribe'>,
	count: (sel: ProjectSelection) => number | null,
	onCount: (count: number | null) => void,
	ms = SELECTION_STABLE_MS,
): () => void {
	let timer: ReturnType<typeof setTimeout> | null = null
	const stop = pane.subscribe((event) => {
		if (event.type !== 'selection') return
		if (timer !== null) clearTimeout(timer)
		timer = null
		const sel = event.selection
		if (!sel || isEmptySelection(sel)) {
			onCount(null)
			return
		}
		timer = setTimeout(() => {
			timer = null
			const words = count(sel)
			onCount(words === null || words === 0 ? null : words)
		}, ms)
	})
	return () => {
		stop()
		if (timer !== null) clearTimeout(timer)
		timer = null
	}
}
