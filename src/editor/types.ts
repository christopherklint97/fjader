// The editor's contract (architecture.md section 8, docs/specs/05-editor-windowing.md). Position,
// TextRange and GoOptions are the types of model/types.ts and are not redefined here.
import type { FormatProfile } from '../model/profile'
import type { GoOptions, Position, SceneId, TextRange } from '../model/types'
import type { Navigator, ProjectStore, SceneStore, UndoCoordinator } from '../project/types'
import type { StorageClient } from '../storage/protocol'

export type EditorCommand =
	| 'toggleEm'
	| 'toggleStrong'
	| 'toggleUnderline'
	| 'toggleStrike'
	| 'setParagraph'
	| 'setHeading1'
	| 'setHeading2'
	| 'setHeading3'
	| 'toggleBlockquote'
	| 'insertSceneBreak'

export interface FormatState {
	marks: { em: boolean; strong: boolean; underline: boolean; strike: boolean }
	block: 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'blockquote' | 'mixed'
	canEdit: boolean // false when no scene has focus
}

export interface ProjectSelection {
	anchor: Position
	head: Position
}

export type EditorEvent =
	| { type: 'selection'; selection: ProjectSelection | null }
	| { type: 'format'; state: FormatState }
	| { type: 'focus' }
	| { type: 'blur' }
	| { type: 'viewport'; first: SceneId; last: SceneId } // scenes intersecting the viewport

export interface EditorPaneDeps {
	paneId: string
	profile: FormatProfile
	project: ProjectStore
	scenes: SceneStore
	undo: UndoCoordinator
	navigator: Navigator
	/** Copying a selection that spans scenes not in memory reads them from storage (package 07). */
	storage: Pick<StorageClient, 'clipboardContent'>
}

export interface EditorPane {
	jumpTo(pos: Position, opts?: GoOptions): Promise<void>
	selection(): ProjectSelection | null
	setSelection(sel: ProjectSelection): void
	setDecorations(
		source: string,
		className: string,
		ranges: ReadonlyMap<SceneId, readonly TextRange[]>,
	): void
	run(command: EditorCommand): boolean
	formatState(): FormatState
	focus(): void
	subscribe(listener: (e: EditorEvent) => void): () => void
	destroy(): void
}
