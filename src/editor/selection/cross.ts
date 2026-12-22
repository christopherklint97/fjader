// A selection that spans scenes (architecture.md section 8.3, docs/specs/07-cross-scene-editing.md).
// A browser will not extend a selection out of the editor it began in, so the pane keeps such a
// selection itself, as two project positions, and draws the part inside each mounted scene with a
// decoration that looks like the native selection.
import type { Node as PMNode } from 'prosemirror-model'
import { type EditorState, Plugin, PluginKey } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import type { ScenePart } from '../../model/clipboard'
import { posAtOffset } from '../../model/text'
import type { Position, SceneId } from '../../model/types'
import type { ProjectSelection } from '../types'

/** The part of a cross-scene selection drawn in one scene, in ProseMirror positions; `full` when
 * the whole scene is selected. */
export type CrossRange = { from: number; to: number } | 'full' | null

export const crossKey = new PluginKey<CrossRange>('cross-selection')

/** Draws the scene's part of a cross-scene selection, set with a `crossKey` meta. A change to the
 * document drops it (the pane ends the selection then). */
export function crossPlugin(): Plugin<CrossRange> {
	return new Plugin<CrossRange>({
		key: crossKey,
		state: {
			init: () => null,
			apply(tr, value) {
				const meta = tr.getMeta(crossKey) as CrossRange | undefined
				if (meta !== undefined) return meta
				return tr.docChanged ? null : value
			},
		},
		props: {
			decorations(state: EditorState) {
				const range = crossKey.getState(state)
				if (!range) return null
				const doc = state.doc
				const from = range === 'full' ? 0 : range.from
				const to = range === 'full' ? doc.content.size : range.to
				if (to <= from) return null
				const decorations: Decoration[] = []
				// Inline decorations on the text, and node decorations on scene breaks, so that the
				// drawing matches what a native selection paints.
				doc.nodesBetween(from, to, (node, pos) => {
					if (node.isTextblock) {
						const start = Math.max(from, pos + 1)
						const end = Math.min(to, pos + node.nodeSize - 1)
						if (end > start) decorations.push(Decoration.inline(start, end, { class: 'xsel' }))
						return false
					}
					if (node.isLeaf && pos >= from && pos + node.nodeSize <= to) {
						decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'xsel-node' }))
					}
					return true
				})
				return DecorationSet.create(doc, decorations)
			},
		},
	})
}

/** True when the selection's ends are in different scenes. */
export function isCross(sel: ProjectSelection | null): boolean {
	return sel !== null && sel.anchor.sceneId !== sel.head.sceneId
}

/** The selection's ends in manuscript order. */
export function ordered(
	sel: ProjectSelection,
	indexOf: (sceneId: SceneId) => number,
): [Position, Position] {
	const a = indexOf(sel.anchor.sceneId)
	const h = indexOf(sel.head.sceneId)
	const forward = a < h || (a === h && sel.anchor.offset <= sel.head.offset)
	return forward ? [sel.anchor, sel.head] : [sel.head, sel.anchor]
}

/** The scenes a selection touches, in manuscript order, with the text range of each. */
export function partsOf(
	sel: ProjectSelection,
	manuscript: readonly SceneId[],
	indexOf: (sceneId: SceneId) => number,
): { sceneId: SceneId; part: ScenePart }[] {
	const [start, end] = ordered(sel, indexOf)
	const first = indexOf(start.sceneId)
	const last = indexOf(end.sceneId)
	if (first < 0 || last < 0) return []
	const out: { sceneId: SceneId; part: ScenePart }[] = []
	for (let i = first; i <= last; i++) {
		const sceneId = manuscript[i] as SceneId
		out.push({
			sceneId,
			part: {
				from: i === first ? start.offset : null,
				to: i === last ? end.offset : null,
			},
		})
	}
	return out
}

/** A scene's part as a range in its document. */
export function rangeIn(doc: PMNode, part: ScenePart): CrossRange {
	if (part.from === null && part.to === null) return 'full'
	const from = part.from === null ? 0 : posAtOffset(doc, part.from)
	const to = part.to === null ? doc.content.size : posAtOffset(doc, part.to)
	return { from, to }
}

export function sameRange(a: CrossRange, b: CrossRange): boolean {
	if (a === b) return true
	if (a === null || b === null || a === 'full' || b === 'full') return false
	return a.from === b.from && a.to === b.to
}
