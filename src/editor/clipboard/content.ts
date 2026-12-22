// Reading the clipboard (docs/specs/07-cross-scene-editing.md, "Paste"). The formats themselves,
// and building them, are in model/clipboard.ts. A paste inside one scene is ProseMirror's own, with
// the parser below, so that both paths read the app's HTML alike.
import { type ParseOptions, DOMParser as PMDOMParser, type Schema, Slice } from 'prosemirror-model'

/** The schema's parser, keeping white space inside the app's marker element: the app writes its
 * HTML from the documents, so every space in it is the writer's (ProseMirror collapses runs of
 * spaces and drops edge spaces in HTML it did not write itself). */
class ClipboardParser extends PMDOMParser {
	override parseSlice(dom: Node, options: ParseOptions = {}): Slice {
		const ours = (dom as Element).querySelector?.('[data-fjader]')
		return super.parseSlice(dom, ours ? { ...options, preserveWhitespace: true } : options)
	}
}

const parsers = new WeakMap<Schema, ClipboardParser>()

/** The clipboard parser of a schema, for the editors' `clipboardParser` prop and for
 * sliceFromClipboard. */
export function clipboardParser(schema: Schema): PMDOMParser {
	let parser = parsers.get(schema)
	if (!parser) {
		const { rules } = PMDOMParser.fromSchema(schema)
		parser = new ClipboardParser(schema, rules)
		parsers.set(schema, parser)
	}
	return parser
}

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
		const slice = clipboardParser(schema).parseSlice(inert.body)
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
