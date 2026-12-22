// The interfaces of the four stores (architecture.md sections 7 and 8.5,
// docs/specs/04-project-state.md). Features and the editor program against these.
import type { Node as PMNode } from 'prosemirror-model'
import type { Transform } from 'prosemirror-transform'
import type * as Y from 'yjs'
import type { FormatProfile } from '../model/profile'
import type {
	GoOptions,
	NodeId,
	NodePatch,
	NodeRow,
	Position,
	ProjectMeta,
	SceneId,
	SceneStats,
} from '../model/types'
import type { NewNode, StorageClient } from '../storage/protocol'

export type EditOrigin = 'edit' | 'structure'

export interface SceneDoc {
	sceneId: SceneId
	ydoc: Y.Doc
	body: Y.XmlFragment
	undo: Y.UndoManager
}

/** A scene's editor, as a pane registers it with SceneStore.mount (an addition to section 7 for
 * package 05). apply runs an `edit` change through the editor, so that its selection and plugins
 * see it as a local transaction. */
export interface MountedScene {
	apply(edit: (doc: PMNode) => Transform): void
}

/** Why saving has stopped, for the notice of architecture.md section 12. */
export type SaveProblem =
	| { kind: 'retrying' } // a write-error not yet followed by durable
	| { kind: 'invalid'; sceneIds: SceneId[] } // these scenes stopped saving until reopened
	| { kind: 'stopped' } // storage gave up; nothing more is stored
	| { kind: 'storage'; code: 'corrupt' | 'quota' } // section 12: its screen; quota clears on the next write

export interface SceneStore {
	prefetch(sceneIds: SceneId[]): void
	has(sceneId: SceneId): boolean
	acquire(sceneId: SceneId): Promise<SceneDoc>
	acquireNow(sceneId: SceneId): SceneDoc | null
	release(sceneId: SceneId): void
	apply(sceneId: SceneId, origin: EditOrigin, edit: (doc: PMNode) => Transform): Promise<void>
	/** Runs fn and sends storage the updates made meanwhile together when it ends, to be stored
	 * in one transaction: a change across scenes is kept whole or not at all (package 07). Nested
	 * and overlapping calls send once, when the last ends. */
	together<T>(fn: () => Promise<T>): Promise<T>
	saveState(): 'saved' | 'saving' | 'error'
	subscribe(listener: () => void): () => void

	// Additions beyond section 7, recorded in the package 04 pull request.
	/** Registers the editor of a mounted scene; the returned function unregisters it. */
	mount(sceneId: SceneId, editor: MountedScene): () => void
	/** The details behind saveState() === 'error', or null. */
	saveProblem(): SaveProblem | null
	/** Calls listener after any loaded scene's document changes (any origin but `load`). */
	onChange(listener: (sceneId: SceneId) => void): () => void
	/** The plain text of every scene held in memory, for the "not being saved" download. */
	loadedTexts(): { sceneId: SceneId; text: string }[]
	/** The live statistics of a loaded scene, or undefined when it is not in memory. */
	liveStats(sceneId: SceneId): SceneStats | undefined
	/** Destroys the scenes' documents and drops their held updates (before a purge). */
	drop(sceneIds: SceneId[]): void
	/** Destroys every document; nothing more is sent. */
	destroy(): void
}

export interface UndoCoordinator {
	undo(): Promise<Position | null>
	redo(): Promise<Position | null>
	canUndo(): boolean
	canRedo(): boolean
	group<T>(fn: () => Promise<T>): Promise<T>
	clear(sceneIds: SceneId[]): void
	subscribe(listener: () => void): () => void
}

export interface Navigator {
	current(): Position | null
	report(paneId: string, pos: Position): void
	goTo(pos: Position, opts?: GoOptions): void
	back(): void
	forward(): void
	canGoBack(): boolean
	canGoForward(): boolean
	onGo(listener: (pos: Position, opts?: GoOptions) => void): () => void
	// Addition beyond section 7: called after goTo, back and forward (when canGoBack or
	// canGoForward may have changed), and after report() when the scene changed (package 11:
	// the snapshots panel follows the caret). Not called for a report within one scene.
	subscribe(listener: () => void): () => void
	// Addition for package 06: a pane reports the caret a moment after it moves; sync() asks every
	// pane to report now, so that a command that cuts at the caret (split) reads the caret's place.
	sync(): void
	onSync(listener: () => void): () => void
}

export interface ProjectStore {
	meta(): ProjectMeta
	setMeta(patch: Partial<ProjectMeta>): Promise<void>
	node(id: NodeId): NodeRow | undefined
	children(parentId: NodeId | null): readonly NodeRow[]
	trashed(): readonly NodeRow[]
	manuscript(): readonly SceneId[]
	indexOf(sceneId: SceneId): number
	stats(sceneId: SceneId): SceneStats
	totalWords(): number

	createScene(
		parentId: NodeId | null,
		after: NodeId | null,
		init?: { title?: string; doc?: PMNode },
	): Promise<NodeRow>
	createFolder(parentId: NodeId | null, after: NodeId | null, title?: string): Promise<NodeRow>
	update(id: NodeId, patch: NodePatch): Promise<void>
	move(id: NodeId, parentId: NodeId | null, after: NodeId | null): Promise<void>
	trash(id: NodeId): Promise<void>
	restore(id: NodeId): Promise<void>
	purge(ids: NodeId[]): Promise<void>
	/** `asDayStart`: the nodes are a new project's content, not written today (word targets). */
	importNodes(nodes: NewNode[], options?: { asDayStart?: boolean }): Promise<void>

	splitScene(at: Position): Promise<SceneId>
	mergeWithPrevious(sceneId: SceneId): Promise<void>

	subscribe(listener: () => void): () => void
	version(): number
}

export interface Project {
	storage: StorageClient
	profile: FormatProfile
	store: ProjectStore
	scenes: SceneStore
	undo: UndoCoordinator
	navigator: Navigator
	/** Saves everything held, then closes storage. Rejects, and leaves the project open, when
	 * changes could not be saved; `discard` closes it regardless. */
	close(options?: { discard?: boolean }): Promise<void>
}
