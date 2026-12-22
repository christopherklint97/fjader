// HTML to blocks: the sanitising step for `mammoth` and `marked` output (docs/specs/15-import.md,
// "read.ts"). The HTML is parsed with DOMParser into a separate document, which has no browsing
// context: scripts do not run, images and frames are not fetched, event handlers never fire. It
// is then walked with an allow-list; an element that is not on it contributes only its text, and
// the HTML is never inserted into the page.
import type { ImportBlock, ImportRun, ImportWarning } from './blocks'

/** Elements below this depth contribute their text only, so that nesting cannot exhaust the
 * stack (browsers stop their parser at 512 levels; other sources may not). */
const MAX_DEPTH = 100

/** Elements whose content is never text of the document. */
const DROPPED = new Set([
	'script',
	'style',
	'template',
	'noscript',
	'head',
	'title',
	'iframe',
	'frame',
	'frameset',
	'object',
	'embed',
	'applet',
	'svg',
	'math',
	'audio',
	'video',
	'canvas',
	'select',
	'textarea',
	'input',
	'button',
	'link',
	'meta',
	'base',
	'form',
])

/** Elements that end the paragraph before them and the one after them. */
const BLOCKISH = new Set([
	'address',
	'article',
	'aside',
	'body',
	'caption',
	'center',
	'dd',
	'details',
	'div',
	'dl',
	'dt',
	'fieldset',
	'figcaption',
	'figure',
	'footer',
	'header',
	'hgroup',
	'li',
	'main',
	'nav',
	'ol',
	'section',
	'summary',
	'table',
	'tbody',
	'td',
	'tfoot',
	'th',
	'thead',
	'tr',
	'ul',
])

export const PAGE_BREAK_CLASS = 'fj-page-break'
export const CENTRED_CLASS = 'fj-centred'

interface Marks {
	em?: boolean
	strong?: boolean
	underline?: boolean
	strike?: boolean
}

interface Context {
	marks: Marks
	quote: boolean
	centred: boolean
}

type Template = Pick<ImportBlock, 'kind' | 'level' | 'centred'>

export interface HtmlOptions {
	/** An empty heading is a line of `#` characters (Markdown `#` alone), which the splitting
	 * rules read as a scene break. */
	emptyHeadingIsText?: boolean
}

const counts = () => ({ images: 0, tables: 0, lists: 0, footnotes: 0, comments: 0 })

class Builder {
	readonly blocks: ImportBlock[] = []
	readonly counts = counts()
	private current: ImportBlock | null = null
	private carry: Template | null = null

	constructor(private readonly options: HtmlOptions) {}

	open(template: Template): void {
		this.flush()
		this.carry = null
		this.current = { ...template, runs: [] }
	}

	/** Ends the open block; it is kept when it has text. */
	flush(): void {
		const block = this.current
		this.current = null
		if (!block) return
		const last = block.runs[block.runs.length - 1]
		if (last) last.text = last.text.replace(/ $/, '')
		const runs = block.runs.filter((run) => run.text !== '')
		if (runs.every((run) => /^[\s\u00a0]*$/.test(run.text))) {
			if (block.kind === 'heading' && this.options.emptyHeadingIsText) {
				this.blocks.push({ kind: 'paragraph', runs: [{ text: '#'.repeat(block.level ?? 1) }] })
			}
			return
		}
		block.runs = runs
		this.blocks.push(block)
	}

	/** A line break: the block ends, and what follows is another block like it. */
	lineBreak(ctx: Context): void {
		const open = this.current
		if (open?.kind === 'heading') {
			this.text(' ', ctx)
			return
		}
		const template = open ? { kind: open.kind, level: open.level, centred: open.centred } : null
		this.flush()
		this.carry = template
	}

	pageBreak(): void {
		this.flush()
		this.carry = null
		if (this.blocks[this.blocks.length - 1]?.kind !== 'pagebreak') {
			this.blocks.push({ kind: 'pagebreak', runs: [] })
		}
	}

	text(raw: string, ctx: Context): void {
		let text = raw.replace(/[\t\n\r\f ]+/g, ' ')
		if (text === '') return
		if (!this.current) {
			if (text === ' ') return
			this.open(
				this.carry ?? {
					kind: ctx.quote ? 'blockquote' : 'paragraph',
					centred: ctx.centred || undefined,
				},
			)
		}
		const block = this.current as ImportBlock
		const last = block.runs[block.runs.length - 1]
		if ((last === undefined || last.text.endsWith(' ')) && text.startsWith(' ')) {
			text = text.slice(1)
			if (text === '') return
		}
		const { em, strong, underline, strike } = ctx.marks
		if (
			last &&
			!last.em === !em &&
			!last.strong === !strong &&
			!last.underline === !underline &&
			!last.strike === !strike
		) {
			last.text += text
			return
		}
		const run: ImportRun = { text }
		if (em) run.em = true
		if (strong) run.strong = true
		if (underline) run.underline = true
		if (strike) run.strike = true
		block.runs.push(run)
	}
}

function hasClass(element: Element, name: string): boolean {
	return element.classList?.contains(name) ?? false
}

/** True for `<sup><a href="#footnote-1">`: the reference mark of a note or a comment. */
function noteReference(element: Element): 'footnotes' | 'comments' | null {
	if (element.localName !== 'sup') return null
	const link = element.firstElementChild
	if (link?.localName !== 'a') return null
	const href = link.getAttribute('href') ?? ''
	if (/^#(?:footnote|endnote)-/.test(href)) return 'footnotes'
	if (/^#comment-/.test(href)) return 'comments'
	return null
}

/** True for the list of footnote bodies, or the list of comments, that mammoth appends. */
function noteBodies(element: Element): boolean {
	if (element.localName === 'ol') {
		return /^(?:footnote|endnote)-/.test(element.firstElementChild?.getAttribute('id') ?? '')
	}
	if (element.localName === 'dl') {
		return /^comment-/.test(element.firstElementChild?.getAttribute('id') ?? '')
	}
	return false
}

function visit(node: Node, ctx: Context, builder: Builder, depth: number): void {
	if (node.nodeType === 3) {
		builder.text(node.nodeValue ?? '', ctx)
		return
	}
	if (node.nodeType !== 1) return
	const element = node as Element
	const tag = element.localName
	if (DROPPED.has(tag)) return
	if (depth > MAX_DEPTH) {
		builder.text(element.textContent ?? '', ctx)
		return
	}
	const reference = noteReference(element)
	if (reference) {
		builder.counts[reference]++
		return
	}
	if (noteBodies(element)) return

	const children = () => {
		for (let child = element.firstChild; child; child = child.nextSibling) {
			visit(child, ctx, builder, depth + 1)
		}
	}
	const withMarks = (marks: Marks) => {
		const inner = { ...ctx, marks: { ...ctx.marks, ...marks } }
		for (let child = element.firstChild; child; child = child.nextSibling) {
			visit(child, inner, builder, depth + 1)
		}
	}

	switch (tag) {
		case 'p': {
			const centred =
				ctx.centred ||
				hasClass(element, CENTRED_CLASS) ||
				element.getAttribute('align') === 'center'
			builder.open({ kind: ctx.quote ? 'blockquote' : 'paragraph', centred: centred || undefined })
			const inner = { ...ctx, centred }
			for (let child = element.firstChild; child; child = child.nextSibling) {
				visit(child, inner, builder, depth + 1)
			}
			builder.flush()
			return
		}
		case 'h1':
		case 'h2':
		case 'h3':
		case 'h4':
		case 'h5':
		case 'h6': {
			const level = Number(tag.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6
			builder.open(
				ctx.quote
					? { kind: 'blockquote' }
					: { kind: 'heading', level, centred: ctx.centred || undefined },
			)
			children()
			builder.flush()
			return
		}
		case 'blockquote': {
			builder.flush()
			const inner = { ...ctx, quote: true }
			for (let child = element.firstChild; child; child = child.nextSibling) {
				visit(child, inner, builder, depth + 1)
			}
			builder.flush()
			return
		}
		case 'em':
		case 'i':
			withMarks({ em: true })
			return
		case 'strong':
		case 'b':
			withMarks({ strong: true })
			return
		case 'u':
			withMarks({ underline: true })
			return
		case 's':
		case 'del':
		case 'strike':
			withMarks({ strike: true })
			return
		case 'br':
			builder.lineBreak(ctx)
			return
		case 'hr':
			if (hasClass(element, PAGE_BREAK_CLASS)) {
				builder.pageBreak()
			} else {
				// A thematic break: the line `***` that the splitting rules read as a scene break.
				builder.open({ kind: 'paragraph' })
				builder.text('***', ctx)
				builder.flush()
			}
			return
		case 'img':
			builder.counts.images++
			return
		case 'center': {
			builder.flush()
			const inner = { ...ctx, centred: true }
			for (let child = element.firstChild; child; child = child.nextSibling) {
				visit(child, inner, builder, depth + 1)
			}
			builder.flush()
			return
		}
		case 'pre': {
			builder.flush()
			for (const line of (element.textContent ?? '').split(/\r?\n/)) {
				builder.open({ kind: ctx.quote ? 'blockquote' : 'paragraph' })
				builder.text(line, ctx)
				builder.flush()
			}
			return
		}
		default:
	}

	if (BLOCKISH.has(tag)) {
		if (
			(tag === 'table' || tag === 'ul' || tag === 'ol') &&
			!element.parentElement?.closest('table, ul, ol')
		) {
			builder.counts[tag === 'table' ? 'tables' : 'lists']++
		}
		builder.flush()
		children()
		builder.flush()
		return
	}
	// Any other element (a link, a span, code, small, …) contributes its text.
	children()
}

export interface HtmlResult {
	blocks: ImportBlock[]
	warnings: ImportWarning[]
}

/** The blocks of an HTML string, and what was left out. Never inserts the HTML into the page. */
export function blocksFromHtml(html: string, options: HtmlOptions = {}): HtmlResult {
	const doc = new DOMParser().parseFromString(html, 'text/html')
	const builder = new Builder(options)
	const root: Context = { marks: {}, quote: false, centred: false }
	if (doc.body) {
		for (let child = doc.body.firstChild; child; child = child.nextSibling) {
			visit(child, root, builder, 0)
		}
	}
	builder.flush()
	const warnings: ImportWarning[] = []
	for (const kind of ['images', 'tables', 'lists', 'footnotes', 'comments'] as const) {
		if (builder.counts[kind] > 0) warnings.push({ kind, count: builder.counts[kind] })
	}
	return { blocks: builder.blocks, warnings }
}
