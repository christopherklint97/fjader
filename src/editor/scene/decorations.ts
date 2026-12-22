// Decorations for one scene's editor: highlights set from outside (architecture.md section 8.4)
// and the "Empty scene" placeholder.
import type { Node as PMNode } from 'prosemirror-model'
import { Plugin, PluginKey, type Transaction } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { ySyncPluginKey } from 'y-prosemirror'
import { posAtOffset } from '../../model/text'
import type { TextRange } from '../../model/types'

/** One source's highlights in one scene. */
export interface OutsideRanges {
	className: string
	ranges: readonly TextRange[]
}

export const outsideKey = new PluginKey<DecorationSet>('fjader-outside')

function build(doc: PMNode, sources: Iterable<OutsideRanges>): DecorationSet {
	const decorations: Decoration[] = []
	const size = doc.content.size
	for (const { className, ranges } of sources) {
		for (const { start, end } of ranges) {
			const from = Math.min(posAtOffset(doc, start), size)
			const to = Math.min(posAtOffset(doc, Math.max(start, end)), size)
			if (to > from) decorations.push(Decoration.inline(from, to, { class: className }))
		}
	}
	return DecorationSet.create(doc, decorations)
}

const fromBinding = (tr: Transaction) => tr.getMeta(ySyncPluginKey)?.isChangeOrigin === true

/** Highlights from outside. `current` returns the scene's ranges by source; dispatching a
 * transaction with this plugin's meta set to true rebuilds them. A change that arrives through
 * the binding replaces the whole document, which mapping would collapse, so it rebuilds too. */
export function outsidePlugin(current: () => Iterable<OutsideRanges>): Plugin<DecorationSet> {
	return new Plugin<DecorationSet>({
		key: outsideKey,
		state: {
			init: (_config, state) => build(state.doc, current()),
			apply(tr, set, _old, state) {
				if (tr.getMeta(outsideKey) || (tr.docChanged && fromBinding(tr))) {
					return build(state.doc, current())
				}
				return tr.docChanged ? set.map(tr.mapping, tr.doc) : set
			},
		},
		props: {
			decorations: (state) => outsideKey.getState(state),
		},
	})
}

/** Whether a document has no text: one empty paragraph. */
export function isEmptyDoc(doc: PMNode): boolean {
	return (
		doc.childCount === 1 &&
		doc.firstChild?.isTextblock === true &&
		doc.firstChild.content.size === 0
	)
}

/** Shows `text` in an empty scene while it does not have focus. */
export function placeholderPlugin(text: string): Plugin {
	return new Plugin({
		props: {
			decorations(state) {
				if (!isEmptyDoc(state.doc)) return null
				return DecorationSet.create(state.doc, [
					Decoration.node(0, state.doc.firstChild?.nodeSize ?? 2, {
						class: 'placeholder',
						'data-placeholder': text,
					}),
				])
			},
		},
	})
}
