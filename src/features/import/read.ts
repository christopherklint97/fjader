// Reads a file into blocks (docs/specs/15-import.md, "read.ts"). `mammoth` and `marked` are
// imported here and nowhere else, and load when an import starts.
import { type ImportBlock, ImportError, type ImportWarning } from './blocks'
import { blocksFromHtml, CENTRED_CLASS, PAGE_BREAK_CLASS } from './html'
import { checkDocx } from './zip-guard'

export type { ImportBlock, ImportErrorCode, ImportRun, ImportWarning } from './blocks'
export { ImportError } from './blocks'

/** Files above this size are refused. */
export const MAX_IMPORT_BYTES = 50 * 2 ** 20

export interface ReadResult {
	blocks: ImportBlock[]
	warnings: ImportWarning[]
}

type Format = 'docx' | 'markdown' | 'text'

export function formatOf(name: string): Format | null {
	const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase()
	if (extension === 'docx') return 'docx'
	if (extension === 'md' || extension === 'markdown') return 'markdown'
	if (extension === 'txt') return 'text'
	return null
}

/** UTF-8, or UTF-16 when the bytes start with a byte-order mark. */
export function decodeText(bytes: Uint8Array): string {
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
	return new TextDecoder('utf-8').decode(bytes) // strips a UTF-8 byte-order mark
}

/** Paragraphs are separated by empty lines; a file with no empty line has one paragraph per
 * line. A line break inside a paragraph (hard-wrapped text) is a space. */
export function blocksFromText(text: string): ImportBlock[] {
	const lines = text.replace(/\r\n?/g, '\n')
	const parts = /\n[ \t]*\n/.test(lines) ? lines.split(/\n(?:[ \t]*\n)+/) : lines.split('\n')
	const blocks: ImportBlock[] = []
	for (const part of parts) {
		const paragraph = part.replace(/\s*\n\s*/g, ' ').trim()
		if (paragraph) blocks.push({ kind: 'paragraph', runs: [{ text: paragraph }] })
	}
	return blocks
}

interface MammothParagraph {
	type?: string
	alignment?: string
	styleName?: string
	styleId?: string
	children?: MammothParagraph[]
}

/** Marks a centred paragraph of the default style, so that the style map can give it a class. */
function markCentred<T extends MammothParagraph>(element: T): T {
	if (element.children) {
		element = { ...element, children: element.children.map(markCentred) }
	}
	if (
		element.type === 'paragraph' &&
		element.alignment === 'center' &&
		(!element.styleName || /^(?:normal|body text)$/i.test(element.styleName))
	) {
		return { ...element, styleId: 'FjCentred', styleName: 'fj-centred' }
	}
	return element
}

const STYLE_MAP = [
	`br[type='page'] => hr.${PAGE_BREAK_CLASS}`,
	'u => u',
	'comment-reference => sup',
	`p[style-name='fj-centred'] => p.${CENTRED_CLASS}`,
	"p[style-name='Quote'] => blockquote:fresh",
	"p[style-name='Block Text'] => blockquote:fresh",
	"p[style-name='Intense Quote'] => blockquote:fresh",
]

async function readDocx(bytes: Uint8Array): Promise<ReadResult> {
	const facts = await checkDocx(bytes)
	const loaded = await import('mammoth/mammoth.browser.min.js')
	// The CommonJS module's exports are `default` here; the browser build's bundler may spread them.
	const mammoth = loaded.default ?? (loaded as unknown as typeof loaded.default)
	// What mammoth reads is the rebuilt file, not the original (see zip-guard.ts).
	const input = facts.bytes.buffer.slice(
		facts.bytes.byteOffset,
		facts.bytes.byteOffset + facts.bytes.byteLength,
	) as ArrayBuffer
	const { value: html } = await mammoth.convertToHtml(
		{ arrayBuffer: input },
		{
			styleMap: STYLE_MAP,
			transformDocument: markCentred,
			// Images are counted and dropped; their bytes are never read.
			convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
		},
	)
	const result = blocksFromHtml(html)
	if (facts.trackedChanges > 0) {
		result.warnings.push({ kind: 'trackedChanges', count: facts.trackedChanges })
	}
	return result
}

async function readMarkdown(bytes: Uint8Array): Promise<ReadResult> {
	const { marked } = await import('marked')
	// A line of dashes right under text would make that text a heading; a blank line before every
	// scene-break marker keeps it a break.
	const text = decodeText(bytes).replace(/^( {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*)$/gm, '\n$1')
	const html = marked.parse(text, { async: false, gfm: true, breaks: false })
	return blocksFromHtml(html, { emptyHeadingIsText: true })
}

export async function readFile(file: File): Promise<ReadResult> {
	if (file.size > MAX_IMPORT_BYTES) throw new ImportError('tooLarge')
	const format = formatOf(file.name)
	if (!format) throw new ImportError('unsupported')
	try {
		const bytes = new Uint8Array(await file.arrayBuffer())
		if (format === 'docx') return await readDocx(bytes)
		if (format === 'markdown') return await readMarkdown(bytes)
		return { blocks: blocksFromText(decodeText(bytes)), warnings: [] }
	} catch (error) {
		if (error instanceof ImportError) throw error
		throw new ImportError('unreadable', String(error))
	}
}
