// The format profile (architecture.md section 4.1): one object that tells the editor what a
// document may contain. The editor, the stores and the exporters receive it as a parameter.
import type { Schema } from 'prosemirror-model'
import type { Command, EditorState } from 'prosemirror-state'
import type { SceneStats } from './types'

export interface FormatProfile {
	id: 'prose' // 'screenplay' joins this union in Phase 2
	schema: Schema // ProseMirror schema for one scene
	keymap: Record<string, Command> // what Enter, Tab and similar keys do
	blockCommands: BlockCommand[] // block types the toolbar offers
	estimateHeight(stats: SceneStats, layout: PaneLayout): number // for unmounted slots
}

export type BlockKind =
	'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'blockquote' | 'scene_break'

export interface BlockCommand {
	kind: BlockKind
	labelKey: string // key in src/i18n/en.ts; model/ does not import i18n/
	apply: Command // ProseMirror command for a selection inside one scene
	isActive(state: EditorState): boolean // false for scene_break, which is inserted, not set
}

/** A pane's text metrics, all in CSS px. */
export interface PaneLayout {
	contentWidth: number
	charWidth: number
	lineHeight: number
	blockGap: number
	scenePadding: number
}
