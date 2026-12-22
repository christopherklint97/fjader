// Standard manuscript format ("Shunn"): the mapping from the manuscript structure to a DOCX
// file (docs/specs/14-docx-export.md, "Contracts provided"). Only docx.worker.ts imports this
// file, so the docx package loads only when an export starts.
import {
	AlignmentType,
	Document,
	Header,
	LineRuleType,
	Packer,
	PageNumber,
	Paragraph,
	Tab,
	TabStopType,
	TextRun,
} from 'docx'
import type { ManuscriptInfo } from '../../model/types'
import { wordCountLabel } from './count'
import type { Manuscript, PMNodeJSON } from './manuscript'

export const FONTS = { modern: 'Times New Roman', classic: 'Courier New' } as const

// All measures are twentieths of a point.
const PAGE = { width: 12240, height: 15840 } // US Letter
const MARGIN = 1440 // 1 inch
const TEXT_WIDTH = PAGE.width - 2 * MARGIN
const INDENT = 720 // 0.5 inch
const LINE = 480 // double spacing for 12 pt text
const SIZE = 24 // half-points: 12 pt
/** A third of the text height, in double-spaced lines: 3 inches of 24 pt lines. */
const THIRD_LINES = (PAGE.height - 2 * MARGIN) / 3 / LINE

const BODY = {
	spacing: { line: LINE, lineRule: LineRuleType.EXACT, before: 0, after: 0 },
	alignment: AlignmentType.LEFT,
} as const
const SINGLE = { line: 240, lineRule: LineRuleType.AUTO, before: 0, after: 0 } as const

export interface ExportRequest {
	manuscript: Manuscript
	info: ManuscriptInfo
	title: string
	lang: string
}

function runs(node: PMNodeJSON, lang: string, extra: { bold?: boolean } = {}): TextRun[] {
	const out: TextRun[] = []
	for (const child of node.content ?? []) {
		if (child.type !== 'text' || !child.text) continue
		const names = new Set((child.marks ?? []).map((m) => m.type))
		out.push(
			new TextRun({
				text: child.text,
				italics: names.has('em') || undefined,
				bold: names.has('strong') || extra.bold || undefined,
				underline: names.has('underline') ? {} : undefined,
				strike: names.has('strike') || undefined,
				language: { value: lang },
			}),
		)
	}
	return out
}

function hash(lang: string): Paragraph {
	return new Paragraph({
		...BODY,
		alignment: AlignmentType.CENTER,
		children: [new TextRun({ text: '#', language: { value: lang } })],
	})
}

function blockParagraphs(node: PMNodeJSON, lang: string): Paragraph[] {
	switch (node.type) {
		case 'paragraph':
			return [new Paragraph({ ...BODY, indent: { firstLine: INDENT }, children: runs(node, lang) })]
		case 'heading':
			return [
				new Paragraph({
					...BODY,
					keepNext: true,
					indent: { firstLine: 0 },
					children: runs(node, lang, { bold: true }),
				}),
			]
		case 'blockquote':
			return (node.content ?? []).map(
				(p) =>
					new Paragraph({
						...BODY,
						indent: { left: INDENT, right: INDENT, firstLine: 0 },
						children: runs(p, lang),
					}),
			)
		case 'scene_break':
			return [hash(lang)]
		default:
			return []
	}
}

function hasContent(scene: PMNodeJSON): boolean {
	const walk = (n: PMNodeJSON): boolean =>
		n.type === 'scene_break' || (n.text ?? '').trim() !== '' || (n.content ?? []).some(walk)
	return walk(scene)
}

function emptyLines(count: number, pageBreakFirst: boolean, lang: string): Paragraph[] {
	return Array.from(
		{ length: count },
		(_, i) =>
			new Paragraph({
				...BODY,
				pageBreakBefore: pageBreakFirst && i === 0,
				children: [new TextRun({ text: '', language: { value: lang } })],
			}),
	)
}

function centered(text: string, lang: string, bold = false): Paragraph {
	return new Paragraph({
		...BODY,
		alignment: AlignmentType.CENTER,
		keepNext: true,
		children: [new TextRun({ text, bold: bold || undefined, language: { value: lang } })],
	})
}

/** A heading a third of the way down a new page: empty lines (the first carries the page
 * break), the centred title, one empty line. */
function openingPage(title: string, lang: string): Paragraph[] {
	return [
		...emptyLines(Math.round(THIRD_LINES), true, lang),
		centered(title, lang),
		...emptyLines(1, false, lang),
	]
}

function titleBlock(req: ExportRequest, lang: string): Paragraph[] {
	const { info, manuscript, title } = req
	const contact = info.contact.split('\n').map((l) => l.trimEnd())
	const count = wordCountLabel(manuscript.words)
	const first = contact.shift() ?? ''
	const tab = { type: TabStopType.RIGHT, position: TEXT_WIDTH }
	const paragraphs: Paragraph[] = [
		new Paragraph({
			spacing: SINGLE,
			tabStops: [tab],
			children: [new TextRun({ children: [first, new Tab(), count], language: { value: lang } })],
		}),
		...contact.map(
			(line) =>
				new Paragraph({
					spacing: SINGLE,
					children: [new TextRun({ text: line, language: { value: lang } })],
				}),
		),
	]
	// A third of the way down: the contact block's lines count against the empty lines.
	const used = Math.ceil((paragraphs.length * 240) / LINE)
	paragraphs.push(...emptyLines(Math.max(1, Math.round(THIRD_LINES) - used), false, lang))
	paragraphs.push(centered(title, lang))
	if (info.byline.trim()) paragraphs.push(centered(`by ${info.byline.trim()}`, lang))
	paragraphs.push(...emptyLines(1, false, lang))
	return paragraphs
}

const HASH = Symbol('scene break')

/** A chapter's paragraphs. A `#` stands between scenes and for a scene break; neighbouring ones
 * collapse into one, and none stands at the start or end of the chapter. */
function chapterBody(scenes: PMNodeJSON[], lang: string): Paragraph[] {
	const items: (Paragraph | typeof HASH)[] = []
	scenes.filter(hasContent).forEach((scene, i) => {
		if (i > 0) items.push(HASH)
		for (const block of scene.content ?? []) {
			if (block.type === 'scene_break') items.push(HASH)
			else items.push(...blockParagraphs(block, lang))
		}
	})
	const out: Paragraph[] = []
	let pending = false
	for (const item of items) {
		if (item === HASH) {
			pending = out.length > 0
		} else {
			if (pending) out.push(hash(lang))
			pending = false
			out.push(item)
		}
	}
	return out
}

/** The paragraphs of the whole file. */
export function manuscriptParagraphs(req: ExportRequest): Paragraph[] {
	const lang = req.lang
	const { manuscript } = req
	const novel = manuscript.kind === 'novel'
	const out = titleBlock(req, lang)
	for (const part of manuscript.parts) {
		if (novel && part.title) out.push(...openingPage(part.title, lang))
		for (const chapter of part.chapters) {
			if (novel) {
				// A chapter starts on a new page; an untitled one has no title and no lines.
				if (chapter.title) out.push(...openingPage(chapter.title, lang))
				else out.push(...emptyLines(1, true, lang))
			}
			out.push(...chapterBody(chapter.scenes, lang))
		}
	}
	if (req.info.endMark) out.push(centered('END', lang))
	return out
}

function headerPrefix(info: ManuscriptInfo): string[] {
	const words = [info.surname, info.titleKeyword].map((w) => w.trim()).filter(Boolean)
	return words.length ? [`${words.join(' / ')} / `] : []
}

/** The DOCX file for a manuscript. */
export async function buildDocx(req: ExportRequest): Promise<Uint8Array> {
	const { info, lang } = req
	const font = FONTS[info.font]
	const header = new Header({
		children: [
			new Paragraph({
				alignment: AlignmentType.RIGHT,
				spacing: SINGLE,
				children: [
					new TextRun({
						children: [...headerPrefix(info), PageNumber.CURRENT],
						language: { value: lang },
					}),
				],
			}),
		],
	})
	const doc = new Document({
		title: req.title,
		creator: info.byline,
		lastModifiedBy: info.byline,
		styles: {
			default: {
				document: {
					run: { font, size: SIZE, language: { value: lang } },
					paragraph: { alignment: AlignmentType.LEFT },
				},
			},
		},
		sections: [
			{
				properties: {
					titlePage: true,
					page: {
						size: { width: PAGE.width, height: PAGE.height },
						margin: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
					},
				},
				headers: { default: header, first: new Header({ children: [new Paragraph({})] }) },
				children: manuscriptParagraphs(req),
			},
		],
	})
	return Packer.pack(doc, 'uint8array')
}
