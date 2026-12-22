// The word count of a selection (docs/specs/12-word-targets.md, "Selection"), read from the stores,
// never from the page. The scenes at either end are counted from their text; every scene wholly
// inside the selection counts its words from ProjectStore.stats(), which is live for scenes being
// edited. So a selection over the whole manuscript reads two texts, not six hundred.
import type { FormatProfile } from '../../model/profile'
import { countWords } from '../../model/text'
import type { Position, SceneId } from '../../model/types'
import { fragmentText } from '../../project/fragment-text'
import type { ProjectStore, SceneStore } from '../../project/types'

export interface SelectionStores {
	store: Pick<ProjectStore, 'indexOf' | 'manuscript' | 'stats'>
	scenes: Pick<SceneStore, 'acquireNow' | 'release'>
	profile: Pick<FormatProfile, 'schema'>
}

/** A scene's plain text if its document is in memory (an end of a selection is, being in an
 * editor), else null. Acquiring and releasing a loaded scene leaves it as it was. */
function loadedText({ scenes, profile }: SelectionStores, sceneId: SceneId): string | null {
	const doc = scenes.acquireNow(sceneId)
	if (!doc) return null
	try {
		return fragmentText(doc.body, profile.schema)
	} finally {
		scenes.release(sceneId)
	}
}

/** True when the selection selects nothing. */
export function isEmptySelection(sel: { anchor: Position; head: Position }): boolean {
	return sel.anchor.sceneId === sel.head.sceneId && sel.anchor.offset === sel.head.offset
}

/** The words selected between anchor and head, in either order; null when an end is not a scene
 * of the manuscript. A word cut by an end of the selection counts as one word. */
export function selectionWords(
	sel: { anchor: Position; head: Position },
	stores: SelectionStores,
): number | null {
	const { store } = stores
	const a = store.indexOf(sel.anchor.sceneId)
	const h = store.indexOf(sel.head.sceneId)
	if (a < 0 || h < 0) return null
	const forward = a < h || (a === h && sel.anchor.offset <= sel.head.offset)
	const [from, to] = forward ? [sel.anchor, sel.head] : [sel.head, sel.anchor]
	const [i, j] = forward ? [a, h] : [h, a]

	// A scene not in memory cannot be cut; it is counted whole.
	const part = (sceneId: string, start: number, end?: number): number => {
		const text = loadedText(stores, sceneId)
		return text === null ? store.stats(sceneId).words : countWords(text.slice(start, end))
	}
	if (i === j) return from.offset === to.offset ? 0 : part(from.sceneId, from.offset, to.offset)

	let words = part(from.sceneId, from.offset) + part(to.sceneId, 0, to.offset)
	const order = store.manuscript()
	for (let k = i + 1; k < j; k++) words += store.stats(order[k] as string).words
	return words
}
