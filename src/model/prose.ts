// The prose format profile (architecture.md section 4.1): the schema of one scene, its keys,
// the block types the toolbar offers, and the height estimate for unmounted scenes.
import {
	chainCommands,
	createParagraphNear,
	deleteSelection,
	joinBackward,
	joinForward,
	liftEmptyBlock,
	selectNodeBackward,
	selectNodeForward,
	splitBlock,
	splitBlockAs,
} from 'prosemirror-commands'
import {
	type MarkSpec,
	type NodeSpec,
	type NodeType,
	type Node as PMNode,
	Schema,
} from 'prosemirror-model'
import { type Command, type EditorState, TextSelection, type Transaction } from 'prosemirror-state'
import { findWrapping, liftTarget } from 'prosemirror-transform'
import type { BlockCommand, BlockKind, FormatProfile, PaneLayout } from './profile'
import type { SceneStats } from './types'

/** True when a parsed element sits inside the app's own clipboard HTML (package 07). */
function inApp(dom: HTMLElement): boolean {
	return dom.closest('[data-fjader]') !== null
}

const nodes: Record<string, NodeSpec> = {
	doc: { content: 'block+' },
	paragraph: {
		group: 'block',
		content: 'text*',
		parseDOM: [{ tag: 'p' }],
		toDOM: () => ['p', { dir: 'auto' }, 0],
	},
	heading: {
		group: 'block',
		content: 'text*',
		attrs: { level: { default: 1, validate: 'number' } },
		defining: true,
		// The app writes levels 1 to 3 as <h3> to <h5> (the pane uses <h2> for folder titles);
		// HTML from elsewhere uses <h1> to <h3> for them. Deeper levels become level 3.
		parseDOM: [1, 2, 3, 4, 5, 6].map((n) => ({
			tag: `h${n}`,
			getAttrs: (dom: HTMLElement) => ({
				level: Math.min(3, Math.max(1, inApp(dom) ? n - 2 : n)),
			}),
		})),
		toDOM: (node) => [`h${(node.attrs.level as number) + 2}`, { dir: 'auto' }, 0],
	},
	blockquote: {
		group: 'block',
		content: 'paragraph+',
		defining: true,
		parseDOM: [{ tag: 'blockquote' }],
		toDOM: () => ['blockquote', 0],
	},
	scene_break: {
		group: 'block',
		parseDOM: [{ tag: 'hr' }],
		toDOM: () => ['hr'],
	},
	text: { group: 'inline' },
}

const marks: Record<string, MarkSpec> = {
	// First, so that a provenance span is the outermost element and formatting inside it does
	// not split it.
	provenance: {
		attrs: { origin: {} /* 'ai' | 'ai-edited' */, gen: {} /* generation id, a UUID */ },
		inclusive: false, // typing at either edge of a span is typed text
		excludes: 'provenance',
		parseDOM: [
			{
				tag: 'span[data-prov]',
				getAttrs: (dom: HTMLElement) => {
					// Text pasted from outside the app is typed (architecture.md section 4.3, rule 4).
					if (!inApp(dom)) return false
					const origin = dom.getAttribute('data-prov')
					const gen = dom.getAttribute('data-gen')
					if ((origin !== 'ai' && origin !== 'ai-edited') || !gen) return false
					return { origin, gen }
				},
			},
		],
		toDOM: (mark) => [
			'span',
			{ 'data-prov': mark.attrs.origin as string, 'data-gen': mark.attrs.gen as string },
			0,
		],
	},
	em: {
		parseDOM: [
			{ tag: 'i' },
			{ tag: 'em' },
			{ style: 'font-style=italic' },
			{ style: 'font-style=normal', clearMark: (m) => m.type.name === 'em' },
		],
		toDOM: () => ['em', 0],
	},
	strong: {
		parseDOM: [
			{ tag: 'strong' },
			{ tag: 'b', getAttrs: (dom: HTMLElement) => dom.style.fontWeight !== 'normal' && null },
			{ style: 'font-weight=400', clearMark: (m) => m.type.name === 'strong' },
			{
				style: 'font-weight',
				getAttrs: (v: string) => /^(bold(er)?|[5-9]\d{2,})$/.test(v) && null,
			},
		],
		toDOM: () => ['strong', 0],
	},
	underline: {
		parseDOM: [
			{ tag: 'u' },
			{ style: 'text-decoration', getAttrs: (v: string) => v.includes('underline') && null },
			{ style: 'text-decoration-line', getAttrs: (v: string) => v.includes('underline') && null },
		],
		toDOM: () => ['u', 0],
	},
	strike: {
		parseDOM: [
			{ tag: 's' },
			{ tag: 'del' },
			{ tag: 'strike' },
			{ style: 'text-decoration', getAttrs: (v: string) => v.includes('line-through') && null },
			{
				style: 'text-decoration-line',
				getAttrs: (v: string) => v.includes('line-through') && null,
			},
		],
		toDOM: () => ['s', 0],
	},
}

const schema = new Schema({ nodes, marks })
const {
	paragraph,
	heading,
	blockquote,
	scene_break: sceneBreak,
} = schema.nodes as Record<'paragraph' | 'heading' | 'blockquote' | 'scene_break', NodeType>

// ---- block commands -------------------------------------------------------------------------

interface SelectedBlock {
	node: PMNode
	inQuote: boolean
}

/** The text blocks the selection touches, in document order. */
function selectedBlocks(state: EditorState): SelectedBlock[] {
	const { from, to } = state.selection
	const found: SelectedBlock[] = []
	state.doc.nodesBetween(from, to, (node, _pos, parent) => {
		if (node.isTextblock) {
			found.push({ node, inQuote: parent?.type === blockquote })
			return false
		}
		return true
	})
	return found
}

/** Lifts every selected paragraph out of the block quotes around it. */
function liftOutOfQuotes(tr: Transaction): void {
	const { from, to } = tr.selection
	const range = tr.doc
		.resolve(from)
		.blockRange(tr.doc.resolve(to), (node) => node.type === blockquote)
	if (!range) return
	const target = liftTarget(range)
	if (target !== null) tr.lift(range, target)
}

/** Sets the selected text blocks to one type, lifting them out of block quotes first. */
function setBlock(type: NodeType, attrs: Record<string, unknown> | null): Command {
	return (state, dispatch) => {
		if (selectedBlocks(state).length === 0) return false
		const tr = state.tr
		liftOutOfQuotes(tr)
		tr.setBlockType(tr.selection.from, tr.selection.to, type, attrs)
		if (!tr.docChanged) return false
		dispatch?.(tr.scrollIntoView())
		return true
	}
}

const toggleQuote: Command = (state, dispatch) => {
	const blocks = selectedBlocks(state)
	if (blocks.length === 0) return false
	const tr = state.tr
	if (blocks.every((b) => b.inQuote)) {
		liftOutOfQuotes(tr)
	} else {
		liftOutOfQuotes(tr)
		tr.setBlockType(tr.selection.from, tr.selection.to, paragraph)
		const range = tr.selection.$from.blockRange(tr.selection.$to)
		const wrapping = range && findWrapping(range, blockquote)
		if (!range || !wrapping) return false
		tr.wrap(range, wrapping)
	}
	if (!tr.docChanged) return false
	dispatch?.(tr.scrollIntoView())
	return true
}

/** Inserts a scene break after the top-level block that holds the end of the selection and
 * puts the caret in the block after it, adding an empty paragraph when there is none. */
const insertSceneBreak: Command = (state, dispatch) => {
	const { $to } = state.selection
	const at = $to.depth >= 1 ? $to.after(1) : $to.pos
	if (dispatch) {
		const tr = state.tr.insert(at, sceneBreak.create())
		const afterBreak = at + 1
		const next = tr.doc.resolve(afterBreak).nodeAfter
		if (!next || next.type === sceneBreak) tr.insert(afterBreak, paragraph.create())
		tr.setSelection(TextSelection.near(tr.doc.resolve(afterBreak + 1)))
		dispatch(tr.scrollIntoView())
	}
	return true
}

function blockCommand(
	kind: BlockKind,
	apply: Command,
	isActive: (blocks: SelectedBlock[]) => boolean,
): BlockCommand {
	return {
		kind,
		labelKey: `block.${kind}`,
		apply,
		isActive: (state) => {
			const blocks = selectedBlocks(state)
			return blocks.length > 0 && isActive(blocks)
		},
	}
}

const headingCommand = (level: 1 | 2 | 3) =>
	blockCommand(`heading${level}`, setBlock(heading, { level }), (blocks) =>
		blocks.every((b) => b.node.type === heading && b.node.attrs.level === level),
	)

const blockCommands: BlockCommand[] = [
	blockCommand('paragraph', setBlock(paragraph, null), (blocks) =>
		blocks.every((b) => b.node.type === paragraph && !b.inQuote),
	),
	headingCommand(1),
	headingCommand(2),
	headingCommand(3),
	blockCommand('blockquote', toggleQuote, (blocks) => blocks.every((b) => b.inQuote)),
	{
		kind: 'scene_break',
		labelKey: 'block.scene_break',
		apply: insertSceneBreak,
		isActive: () => false,
	},
]

// ---- keys -----------------------------------------------------------------------------------

/** Enter in a heading: the text after the caret becomes a paragraph. */
const splitHeading: Command = (state, dispatch) => {
	const { $from } = state.selection
	if ($from.parent.type !== heading) return false
	return splitBlockAs(() => ({ type: paragraph }))(state, dispatch)
}

/** True when the selection is a caret at the start of its text block. */
function caretAtStart(state: EditorState): boolean {
	const { empty, $from } = state.selection
	return empty && $from.parent.isTextblock && $from.parentOffset === 0
}

/** Backspace at the start of a heading turns it into a paragraph. */
const headingToParagraph: Command = (state, dispatch) => {
	if (!caretAtStart(state) || state.selection.$from.parent.type !== heading) return false
	return setBlock(paragraph, null)(state, dispatch)
}

/** Backspace at the start of a block quote lifts its first paragraph out of it. */
const liftQuoteStart: Command = (state, dispatch) => {
	if (!caretAtStart(state)) return false
	const { $from } = state.selection
	if ($from.depth < 2 || $from.node(-1).type !== blockquote || $from.index(-1) !== 0) return false
	if (dispatch) {
		const tr = state.tr
		liftOutOfQuotes(tr)
		dispatch(tr.scrollIntoView())
	}
	return true
}

const enter = chainCommands(createParagraphNear, liftEmptyBlock, splitHeading, splitBlock)

// No key here crosses a scene boundary: every command works inside one document.
const keymap: Record<string, Command> = {
	Enter: enter,
	'Shift-Enter': enter, // no hard line breaks in Phase 1
	Backspace: chainCommands(
		deleteSelection,
		headingToParagraph,
		liftQuoteStart,
		joinBackward,
		selectNodeBackward,
	),
	Delete: chainCommands(deleteSelection, joinForward, selectNodeForward),
}

// ---- height estimate ------------------------------------------------------------------------

/** Spike A's measured line-breaking waste. */
const WRAP_WASTE = 1.035

function estimateHeight(stats: SceneStats, layout: PaneLayout): number {
	const perLine = Math.max(1, layout.contentWidth / layout.charWidth)
	// The second term is the half line each block wastes on average.
	const lines = Math.ceil((stats.chars * WRAP_WASTE) / perLine) + Math.ceil(stats.blocks / 2)
	return 2 * layout.scenePadding + lines * layout.lineHeight + stats.blocks * layout.blockGap
}

export const prose: FormatProfile = {
	id: 'prose',
	schema,
	keymap,
	blockCommands,
	estimateHeight,
}
