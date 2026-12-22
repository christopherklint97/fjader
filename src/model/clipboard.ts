// Clipboard data (docs/specs/07-cross-scene-editing.md, "Clipboard formats"), built from documents
// rather than from the DOM, so that scenes that are not mounted can be copied. Strings only: no
// DOM is built, which keeps copying the whole manuscript fast, and lets a worker use it too.
import type { DOMOutputSpec, Fragment, Mark, Node as PMNode } from 'prosemirror-model'
import { posAtOffset } from './text'

/** The text range of one scene that a selection covers: null is the scene's start or end. */
export interface ScenePart {
	from: number | null
	to: number | null
}

/** The blocks of doc between two plain-text offsets (model/text.ts); the first and last may be
 * cut. */
export function partOf(doc: PMNode, part: ScenePart): Fragment {
	const from = part.from === null ? 0 : posAtOffset(doc, part.from)
	const to = part.to === null ? doc.content.size : posAtOffset(doc, part.to)
	return doc.slice(Math.min(from, to), Math.max(from, to)).content
}

/** The blocks of fragment as lines of text: each text block one line (a block quote's paragraphs
 * each their own), a scene break as "#". A document slice holds blocks only: a cut text block is
 * still a block. */
export function blockTexts(fragment: Fragment, out: string[] = []): string[] {
	fragment.forEach((node) => {
		if (node.isTextblock) out.push(node.textContent)
		else if (node.isLeaf) out.push('#')
		else blockTexts(node.content, out)
	})
	return out
}

/** text/plain: blocks separated by one empty line; scenes are joined the same way. */
export function plainOf(fragments: readonly Fragment[]): string {
	return fragments.flatMap((fragment) => blockTexts(fragment)).join('\n\n')
}

const ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
}
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ESCAPES[c] as string)

/** Renders a toDOM array spec to a string, with inner in its hole (0). */
function render(spec: DOMOutputSpec, inner: string): string {
	if (typeof spec === 'string') return escapeHtml(spec)
	if (!Array.isArray(spec)) throw new Error('clipboard: only array DOM specs are supported')
	const [tagSpec, ...rest] = spec as readonly unknown[]
	const tag = String(tagSpec)
	let attrs = ''
	let children = rest
	const first = rest[0]
	if (first && typeof first === 'object' && !Array.isArray(first)) {
		for (const [name, value] of Object.entries(first as Record<string, unknown>)) {
			if (value !== null && value !== undefined) attrs += ` ${name}="${escapeHtml(String(value))}"`
		}
		children = rest.slice(1)
	}
	let body = ''
	for (const child of children) {
		body += child === 0 ? inner : render(child as DOMOutputSpec, inner)
	}
	return tag === 'hr' || tag === 'br' ? `<${tag}${attrs}>` : `<${tag}${attrs}>${body}</${tag}>`
}

function markSpec(mark: Mark): DOMOutputSpec {
	const toDOM = mark.type.spec.toDOM
	if (!toDOM) throw new Error(`clipboard: mark ${mark.type.name} has no toDOM`)
	return toDOM(mark, true)
}

function inlineHtml(node: PMNode): string {
	let html = escapeHtml(node.text ?? '')
	// The innermost mark is the last in the set; the schema's first mark ends up outermost.
	for (let i = node.marks.length - 1; i >= 0; i--) {
		html = render(markSpec(node.marks[i] as Mark), html)
	}
	return html
}

/** The blocks of fragment as the schema writes them. */
export function fragmentHtml(fragment: Fragment): string {
	let html = ''
	fragment.forEach((node) => {
		if (node.isText) {
			html += inlineHtml(node)
			return
		}
		const toDOM = node.type.spec.toDOM
		if (!toDOM) throw new Error(`clipboard: node ${node.type.name} has no toDOM`)
		html += render(toDOM(node), fragmentHtml(node.content))
	})
	return html
}

/** text/html: the blocks as the schema writes them, inside the app's marker element, so that
 * pasting them back keeps provenance (architecture.md section 4.3, rule 4). */
export function htmlOf(fragments: readonly Fragment[]): string {
	return clipboardOf(fragments.map(pieceOf)).html
}

/** One scene's part of the clipboard, built where its document is (here or in the storage
 * worker) and joined with the others by clipboardOf. */
export interface ClipboardPiece {
	blocks: string[]
	html: string
}

export function pieceOf(fragment: Fragment): ClipboardPiece {
	return { blocks: blockTexts(fragment), html: fragmentHtml(fragment) }
}

/** The clipboard's text/plain and text/html for pieces in manuscript order. */
export function clipboardOf(pieces: readonly ClipboardPiece[]): { text: string; html: string } {
	let html = ''
	for (const piece of pieces) html += piece.html
	return {
		text: pieces.flatMap((piece) => piece.blocks).join('\n\n'),
		html: `<div data-fjader="1">${html}</div>`,
	}
}
