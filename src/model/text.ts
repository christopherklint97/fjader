// The plain text of a scene and positions in it (architecture.md section 4.4). Search, find
// highlights, bookmarks, the last caret position and word counts all agree through these.
import type { Node as PMNode } from 'prosemirror-model'
import type { SceneStats } from './types'

/** A block that contributes a line to the plain text: a text block or a leaf block. */
interface Line {
	pos: number // document position before the block
	node: PMNode
	start: number // offset of the line's first character in the plain text
}

function linesOf(doc: PMNode): Line[] {
	const lines: Line[] = []
	let start = 0
	doc.descendants((node, pos) => {
		if (node.isTextblock || (node.isBlock && node.isLeaf)) {
			if (lines.length > 0) start += 1 // the "\n" before this line
			lines.push({ pos, node, start })
			start += node.isTextblock ? node.textContent.length : 0
			return false
		}
		return true
	})
	return lines
}

/** Text blocks in document order, a scene break as an empty line, joined with "\n". */
export function plainText(doc: PMNode): string {
	const parts: string[] = []
	doc.descendants((node) => {
		if (node.isTextblock) {
			parts.push(node.textContent)
			return false
		}
		if (node.isBlock && node.isLeaf) {
			parts.push('')
			return false
		}
		return true
	})
	return parts.join('\n')
}

/** The ProseMirror position of a plain-text offset, clamped to the text. An offset on a "\n"
 * maps to the end of the block before it; the offset of a scene break maps to the position
 * before it. */
export function posAtOffset(doc: PMNode, offset: number): number {
	const lines = linesOf(doc)
	const target = Math.max(0, offset)
	for (const line of lines) {
		if (line.node.isTextblock) {
			const length = line.node.textContent.length
			if (target <= line.start + length) return line.pos + 1 + Math.max(0, target - line.start)
		} else if (target <= line.start) {
			return line.pos
		}
	}
	const last = lines[lines.length - 1]
	if (!last) return 0
	return last.node.isTextblock ? last.pos + last.node.nodeSize - 1 : last.pos
}

/** The plain-text offset of a ProseMirror position. A position between blocks maps to the start
 * of the next line. */
export function offsetAtPos(doc: PMNode, pos: number): number {
	let length = 0
	for (const line of linesOf(doc)) {
		if (line.node.isTextblock) {
			const contentStart = line.pos + 1
			const contentEnd = line.pos + line.node.nodeSize - 1
			if (pos <= contentEnd) return line.start + Math.max(0, pos - contentStart)
			length = line.start + line.node.textContent.length
		} else {
			if (pos <= line.pos) return line.start
			length = line.start
		}
	}
	return length
}

/** The number of runs of non-white-space characters. Under-counts languages written without
 * spaces (architecture.md section 16). */
export function countWords(text: string): number {
	return text.match(/\S+/g)?.length ?? 0
}

export function statsOf(doc: PMNode): SceneStats {
	const text = plainText(doc)
	return { words: countWords(text), chars: text.length, blocks: doc.childCount }
}
