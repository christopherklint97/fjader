// Reading the clipboard for a paste over a selection that spans scenes (docs/specs/07-cross-scene-
// editing.md, "Paste"). The formats themselves, and building them, are in model/clipboard.ts.
// A paste inside one scene is ProseMirror's own, which reads the same formats.
import { DOMParser as PMDOMParser, type Schema, Slice } from 'prosemirror-model'

/** The clipboard's content as a slice of the schema: its HTML read through the schema's parse
 * rules (provenance only inside the app's marker element), else its plain text as paragraphs,
 * one per line. Null when it holds neither. */
export function sliceFromClipboard(
	data: Pick<DataTransfer, 'getData'>,
	schema: Schema,
	doc: Document,
): Slice | null {
	const html = data.getData('text/html')
	if (html) {
		// An inert document: nothing in it runs or loads.
		const inert = doc.implementation.createHTMLDocument('')
		inert.body.innerHTML = html
		const slice = PMDOMParser.fromSchema(schema).parseSlice(inert.body)
		if (slice.content.size > 0) return Slice.maxOpen(slice.content)
	}
	const text = data.getData('text/plain')
	if (!text) return null
	const paragraphs = text
		.split(/(?:\r\n?|\n)+/)
		.filter((line) => line.length > 0)
		.map((line) => schema.node('paragraph', null, schema.text(line)))
	if (paragraphs.length === 0) return null
	return Slice.maxOpen(schema.node('doc', null, paragraphs).content)
}
