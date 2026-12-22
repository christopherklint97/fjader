// Builds the DOCX files the import tests read, from text written here (nothing is copied from a
// real document). `bun src/features/import/test-fixtures.ts <directory>` writes the small ones to disk; the
// unit and browser tests call the builders directly, so no binary file is committed.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'

export interface FixtureRun {
	text?: string
	italic?: boolean
	bold?: boolean
	underline?: boolean
	strike?: boolean
	/** A footnote reference with this id (the note text is in `notes`). */
	footnote?: number
	/** A comment reference with this id (the comment text is in `comments`). */
	comment?: number
	/** Text inside a tracked insertion or deletion. */
	tracked?: 'ins' | 'del'
	/** An image (a one-pixel PNG). */
	image?: boolean
}

export type FixtureItem =
	| 'pagebreak'
	| { table: string[][] }
	| { style?: 'Heading1' | 'Heading2' | 'Quote'; centred?: boolean; runs: (FixtureRun | string)[] }

export interface FixtureOptions {
	notes?: string[]
	comments?: string[]
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PNG = Uint8Array.from(
	atob(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	),
	(c) => c.charCodeAt(0),
)

export const escapeXml = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function runXml(input: FixtureRun | string): string {
	const run = typeof input === 'string' ? { text: input } : input
	if (run.footnote !== undefined) {
		return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${run.footnote}"/></w:r>`
	}
	if (run.comment !== undefined) {
		return `<w:commentRangeStart w:id="${run.comment}"/><w:r><w:t>${escapeXml(run.text ?? '')}</w:t></w:r><w:commentRangeEnd w:id="${run.comment}"/><w:r><w:commentReference w:id="${run.comment}"/></w:r>`
	}
	if (run.image) {
		return `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="Picture"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="i.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImage"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
	}
	const props =
		(run.italic ? '<w:i/>' : '') +
		(run.bold ? '<w:b/>' : '') +
		(run.underline ? '<w:u w:val="single"/>' : '') +
		(run.strike ? '<w:strike/>' : '')
	const rPr = props ? `<w:rPr>${props}</w:rPr>` : ''
	const text = escapeXml(run.text ?? '')
	if (run.tracked === 'del') {
		return `<w:del w:id="9" w:author="A" w:date="2020-01-01T00:00:00Z"><w:r>${rPr}<w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`
	}
	const body = `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`
	return run.tracked === 'ins'
		? `<w:ins w:id="8" w:author="A" w:date="2020-01-01T00:00:00Z">${body}</w:ins>`
		: body
}

function itemXml(item: FixtureItem): string {
	if (item === 'pagebreak') return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
	if ('table' in item) {
		const rows = item.table
			.map(
				(row) =>
					`<w:tr>${row.map((cell) => `<w:tc><w:p><w:r><w:t>${escapeXml(cell)}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`,
			)
			.join('')
		return `<w:tbl>${rows}</w:tbl>`
	}
	const pPr =
		(item.style ? `<w:pStyle w:val="${item.style}"/>` : '') +
		(item.centred ? '<w:jc w:val="center"/>' : '')
	return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${item.runs.map(runXml).join('')}</w:p>`
}

const style = (id: string, name: string) =>
	`<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`

/** The ZIP of a DOCX with these paragraphs; `body` is the document's XML when given. */
export async function buildDocx(
	items: FixtureItem[],
	options: FixtureOptions = {},
	bodyXml?: string,
): Promise<Uint8Array> {
	const { notes = [], comments = [] } = options
	const hasImage = items.some(
		(item) =>
			typeof item === 'object' &&
			'runs' in item &&
			item.runs.some((r) => typeof r === 'object' && r.image),
	)
	const zip = new JSZip()
	const overrides =
		(notes.length
			? '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>'
			: '') +
		(comments.length
			? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
			: '')
	zip.file(
		'[Content_Types].xml',
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${overrides}</Types>`,
	)
	zip.file(
		'_rels/.rels',
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
	)
	const rels = [
		`<Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/>`,
		notes.length
			? `<Relationship Id="rIdNotes" Type="${R}/footnotes" Target="footnotes.xml"/>`
			: '',
		comments.length
			? `<Relationship Id="rIdComments" Type="${R}/comments" Target="comments.xml"/>`
			: '',
		hasImage ? `<Relationship Id="rIdImage" Type="${R}/image" Target="media/image1.png"/>` : '',
	].join('')
	zip.file(
		'word/_rels/document.xml.rels',
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
	)
	zip.file(
		'word/styles.xml',
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}">${style('Normal', 'Normal')}${style('Heading1', 'heading 1')}${style('Heading2', 'heading 2')}${style('Quote', 'Quote')}</w:styles>`,
	)
	zip.file(
		'word/document.xml',
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${bodyXml ?? items.map(itemXml).join('')}</w:body></w:document>`,
	)
	if (notes.length) {
		const separators = `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>`
		const bodies = notes
			.map(
				(note, i) =>
					`<w:footnote w:id="${i + 1}"><w:p><w:r><w:t>${escapeXml(note)}</w:t></w:r></w:p></w:footnote>`,
			)
			.join('')
		zip.file(
			'word/footnotes.xml',
			`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes xmlns:w="${W}">${separators}${bodies}</w:footnotes>`,
		)
	}
	if (comments.length) {
		const bodies = comments
			.map(
				(comment, i) =>
					`<w:comment w:id="${i}" w:author="A" w:initials="A"><w:p><w:r><w:t>${escapeXml(comment)}</w:t></w:r></w:p></w:comment>`,
			)
			.join('')
		zip.file(
			'word/comments.xml',
			`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${W}">${bodies}</w:comments>`,
		)
	}
	if (hasImage) zip.file('word/media/image1.png', PNG)
	return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

/** The DOCX of the browser test: italic, bold, a block quote, a page break and a footnote. */
export const MIXED_ITEMS: FixtureItem[] = [
	{ style: 'Heading1', runs: ['The First Part'] },
	{
		runs: [
			'Plain words, ',
			{ text: 'slanted words', italic: true },
			' and ',
			{ text: 'heavy words', bold: true },
			'.',
		],
	},
	{ runs: ['A line with a note', { footnote: 1 }, ' in it.'] },
	{ style: 'Quote', runs: ['A quoted line.'] },
	'pagebreak',
	{ runs: ['After the page break.'] },
]
export const MIXED_OPTIONS: FixtureOptions = { notes: ['The note text.'] }

/** A manuscript of about `words` words in chapters of 25 scenes of a few paragraphs each, made of
 * numbered words so that no text is borrowed. Returns the DOCX and its paragraphs in order. */
export async function buildLongDocx(
	words: number,
	perParagraph = 100,
): Promise<{ bytes: Uint8Array; paragraphs: string[] }> {
	const paragraphs: string[] = []
	const parts: string[] = []
	let made = 0
	let chapter = 0
	let sinceBreak = 0
	while (made < words) {
		if (sinceBreak === 0) {
			chapter++
			const title = `Chapter ${chapter}`
			parts.push(
				`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${title}</w:t></w:r></w:p>`,
			)
		}
		const count = Math.min(perParagraph, words - made)
		const text = Array.from({ length: count }, (_, i) => `w${made + i}`).join(' ')
		made += count
		paragraphs.push(text)
		parts.push(`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
		sinceBreak++
		if (sinceBreak % 4 === 0 && made < words) {
			parts.push('<w:p><w:r><w:t>***</w:t></w:r></w:p>')
		}
		if (sinceBreak === 40) sinceBreak = 0
	}
	return { bytes: await buildDocx([], {}, parts.join('')), paragraphs }
}

/** A DOCX whose main part inflates to `bytes` of zeros: a few hundred KB on disk. */
export async function buildBombDocx(bytes: number): Promise<Uint8Array> {
	const zip = await JSZip.loadAsync(await buildDocx([{ runs: ['a'] }]))
	zip.file('word/document.xml', new Uint8Array(bytes))
	return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

async function main() {
	const dir = process.argv[2]
	if (!dir) throw new Error('usage: bun src/features/import/test-fixtures.ts <directory>')
	mkdirSync(dir, { recursive: true })
	writeFileSync(path.join(dir, 'mixed.docx'), await buildDocx(MIXED_ITEMS, MIXED_OPTIONS))
	console.log(`wrote ${path.join(dir, 'mixed.docx')}`)
}

if (import.meta.main) void main()
