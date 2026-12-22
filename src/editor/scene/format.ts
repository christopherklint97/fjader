// Formatting commands and the format state for one scene's editor (docs/specs/05-editor-windowing.md,
// "run" and "formatState"). The block commands are the profile's; this file only maps names.
import { toggleMark } from 'prosemirror-commands'
import type { MarkType } from 'prosemirror-model'
import type { Command, EditorState } from 'prosemirror-state'
import type { BlockKind, FormatProfile } from '../../model/profile'
import type { EditorCommand, FormatState } from '../types'

const MARKS = {
	toggleEm: 'em',
	toggleStrong: 'strong',
	toggleUnderline: 'underline',
	toggleStrike: 'strike',
} as const

const BLOCKS: Record<string, BlockKind> = {
	setParagraph: 'paragraph',
	setHeading1: 'heading1',
	setHeading2: 'heading2',
	setHeading3: 'heading3',
	toggleBlockquote: 'blockquote',
	insertSceneBreak: 'scene_break',
}

/** The ProseMirror command for an EditorCommand, or null when the profile lacks it. */
export function commandFor(profile: FormatProfile, command: EditorCommand): Command | null {
	if (command in MARKS) {
		const type = profile.schema.marks[MARKS[command as keyof typeof MARKS]]
		return type ? toggleMark(type) : null
	}
	const kind = BLOCKS[command]
	return profile.blockCommands.find((c) => c.kind === kind)?.apply ?? null
}

function markActive(state: EditorState, type: MarkType | undefined): boolean {
	if (!type) return false
	const { from, to, empty, $from } = state.selection
	if (empty) return type.isInSet(state.storedMarks ?? $from.marks()) !== undefined
	return state.doc.rangeHasMark(from, to, type)
}

const ORDER = ['heading1', 'heading2', 'heading3', 'blockquote', 'paragraph'] as const

export function formatStateOf(
	profile: FormatProfile,
	state: EditorState | null,
	canEdit: boolean,
): FormatState {
	if (!state) {
		return {
			marks: { em: false, strong: false, underline: false, strike: false },
			block: 'mixed',
			canEdit,
		}
	}
	const marks = profile.schema.marks
	let block: FormatState['block'] = 'mixed'
	for (const kind of ORDER) {
		if (profile.blockCommands.find((c) => c.kind === kind)?.isActive(state)) {
			block = kind
			break
		}
	}
	return {
		marks: {
			em: markActive(state, marks.em),
			strong: markActive(state, marks.strong),
			underline: markActive(state, marks.underline),
			strike: markActive(state, marks.strike),
		},
		block,
		canEdit,
	}
}

export const sameFormat = (a: FormatState, b: FormatState) =>
	a.block === b.block &&
	a.canEdit === b.canEdit &&
	a.marks.em === b.marks.em &&
	a.marks.strong === b.marks.strong &&
	a.marks.underline === b.marks.underline &&
	a.marks.strike === b.marks.strike
