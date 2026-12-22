// The plain text and statistics of a scene read straight from its Y.XmlFragment, without building
// a ProseMirror document. They equal plainText() and statsOf() of model/text.ts for the same
// content (the unit test holds them to that); they are cheap enough to run while the writer types.
import type { Schema } from 'prosemirror-model'
import * as Y from 'yjs'
import { countWords } from '../model/text'
import type { SceneStats } from '../model/types'

function textOf(element: Y.XmlElement): string {
	let text = ''
	for (const child of element.toArray()) {
		if (child instanceof Y.XmlText) {
			for (const op of child.toDelta() as { insert?: unknown }[]) {
				if (typeof op.insert === 'string') text += op.insert
			}
		}
	}
	return text
}

/** The lines of plainText(): one per text block, an empty one per leaf block. */
function lines(fragment: Y.XmlFragment, schema: Schema): string[] {
	const parts: string[] = []
	const visit = (element: Y.XmlElement) => {
		const type = schema.nodes[element.nodeName]
		if (type?.isTextblock) {
			parts.push(textOf(element))
			return
		}
		if (type?.isBlock && type.isLeaf) {
			parts.push('')
			return
		}
		for (const child of element.toArray()) {
			if (child instanceof Y.XmlElement) visit(child)
		}
	}
	for (const child of fragment.toArray()) {
		if (child instanceof Y.XmlElement) visit(child)
	}
	return parts
}

export function fragmentText(fragment: Y.XmlFragment, schema: Schema): string {
	return lines(fragment, schema).join('\n')
}

export function fragmentStats(fragment: Y.XmlFragment, schema: Schema): SceneStats {
	const text = fragmentText(fragment, schema)
	// An empty body reads as one empty paragraph (model/convert.ts).
	return { words: countWords(text), chars: text.length, blocks: Math.max(1, fragment.length) }
}
