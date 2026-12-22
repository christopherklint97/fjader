// The storage protocol (architecture.md section 6.3): the types both sides of the storage
// worker share. Package 03 implements lifecycle, tree, documents and project settings; the
// other handlers belong to the packages named beside them.
import type { ClipboardPiece, ScenePart } from '../model/clipboard'
import type {
	NewProject,
	NodeId,
	NodePatch,
	NodeRow,
	ProjectId,
	ProjectMeta,
	SceneId,
	SearchQuery,
	SnapshotId,
	TextRange,
} from '../model/types'

export type StorageErrorCode =
	| 'unavailable' // no OPFS, or the worker failed to start
	| 'quota' // out of space
	| 'corrupt' // SQLite reports a damaged or foreign file
	| 'newer-schema' // written by a newer version of the app
	| 'migration-failed'
	| 'io' // any other storage failure
	| 'not-found'
	| 'invalid' // bad arguments, including an invalid search pattern
	| 'not-implemented' // the handler has not been built yet

/** One update for appendUpdates. */
export interface UpdateToStore {
	sceneId: SceneId
	seq: number
	bytes: Uint8Array
}

export interface StorageError {
	code: StorageErrorCode
	message: string
}

/** A scene's text range to copy (package 07). */
export interface ClipboardPart extends ScenePart {
	sceneId: SceneId
}

export interface StorageClient {
	// lifecycle
	open(p: {
		projectId: ProjectId
		create?: NewProject
		importFrom?: Uint8Array
		importTitle?: string
	}): Promise<ProjectMeta>
	flush(): Promise<void> // resolves when every queued update is committed
	close(): Promise<void> // flush, compact, checkpoint, close, release the lock
	restart(): Promise<void> // terminate the worker, start a new one, reopen; emits 'restarted' (section 6.4)
	on(listener: (e: StorageEvent) => void): () => void

	// tree
	loadTree(): Promise<NodeRow[]> // live and trashed nodes
	createNodes(nodes: NewNode[], options?: { asDayStart?: boolean }): Promise<void> // one transaction; asDayStart: a new project's imported content, not written today
	updateNode(id: NodeId, patch: NodePatch): Promise<void> // title, synopsis, status, labels
	moveNode(id: NodeId, parentId: NodeId | null, ord: string): Promise<void>
	trashNode(id: NodeId): Promise<void>
	restoreNode(id: NodeId): Promise<void>
	purgeNodes(ids: NodeId[]): Promise<void> // commits the queue first, then deletes for good, with documents

	// documents
	openDocs(sceneIds: SceneId[]): Promise<StoredDoc[]> // buffers are transferred
	appendUpdate(sceneId: SceneId, seq: number, bytes: Uint8Array): void // notification
	// Updates to several scenes that are stored together, in one transaction, or not at all (a
	// change across scenes, package 07). A notification.
	appendUpdates(updates: UpdateToStore[]): void
	closeDoc(sceneId: SceneId): void // notification
	// The clipboard pieces of parts of stored scenes, one per part (package 07); queued updates
	// for them are committed first. model/clipboard.ts has the formats.
	clipboardContent(parts: ClipboardPart[]): Promise<ClipboardPiece[]>

	// search (package 09)
	search(q: SearchQuery, limit: number): Promise<SearchResult>
	searchScene(q: SearchQuery, sceneId: SceneId): Promise<TextRange[]>
	allText(): Promise<{ sceneId: SceneId; body: string }[]> // manuscript order

	// snapshots (package 11)
	createSnapshot(sceneId: SceneId, kind: SnapshotKind, name?: string): Promise<SnapshotMeta>
	listSnapshots(sceneId: SceneId): Promise<SnapshotMeta[]>
	getSnapshot(id: SnapshotId): Promise<{ meta: SnapshotMeta; state: Uint8Array }>
	renameSnapshot(id: SnapshotId, name: string): Promise<void>
	deleteSnapshot(id: SnapshotId): Promise<void>

	// bookmarks (package 10)
	listBookmarks(): Promise<Bookmark[]>
	putBookmark(b: Bookmark): Promise<void>
	deleteBookmark(id: string): Promise<void>

	// project settings and counters
	getMeta(): Promise<ProjectMeta>
	setMeta(patch: Partial<ProjectMeta>): Promise<void>
	wordsToday(): Promise<{ day: string; startWords: number; endWords: number }> // package 12

	// backup and diagnostics (package 13)
	exportBackup(): Promise<BackupExport> // the live project is not stamped
	markBackedUp(b: { exportedAt: number; token: number }): Promise<void> // after the file was saved
	stats(): Promise<{
		bytes: number
		freeBytes: number
		schemaVersion: number
		sqliteVersion: string
	}>
	check(): Promise<{ ok: boolean; detail: string }>
	// The project's database file as SQLite would read it (the main file with the committed part
	// of its write-ahead log), without opening or migrating it, for the screens of a project that
	// does not open (section 12). Works with no project open (the client starts a worker of its
	// own for the read) or with this project open; buffer is transferred.
	projectFile(projectId: ProjectId): Promise<Uint8Array>
	// `PRAGMA quick_check` on a project, open here or not; one that is not open is checked on a
	// copy of its file in memory, so it is neither opened, migrated nor written. Both reject with
	// `io` at once when another tab or window has the project.
	checkProject(projectId: ProjectId): Promise<{ ok: boolean; detail: string }>
}

export interface StoredDoc {
	sceneId: SceneId
	state: Uint8Array
	updates: Uint8Array[]
	lastSeq: number
}
export interface NewNode extends NodeRow {
	state?: Uint8Array // initial document of a scene
}
export interface BackupExport {
	bytes: Uint8Array // the database file, stamped with last_backup_at = exportedAt (section 12)
	exportedAt: number
	token: number // the worker's change counter at export time
}

export type StorageEvent =
	| { type: 'lock-waiting' }
	| { type: 'durable'; sceneId: SceneId; seq: number } // every update of the scene up to seq is stored
	| { type: 'discarded'; sceneId: SceneId; seq: number } // updates up to seq were dropped: the scene no longer exists
	| { type: 'write-error'; error: StorageError; attempts: number; sceneId?: SceneId } // sceneId: failure isolated to that scene
	| { type: 'restarted'; meta: ProjectMeta } // a new worker has the project open (section 6.4)
	| { type: 'stopped'; error: StorageError } // recovery failed; nothing more will be stored
	| { type: 'scene-stats'; sceneId: SceneId; words: number; chars: number; blocks: number }

export interface SearchHit {
	sceneId: SceneId
	range: TextRange
	before: string
	match: string
	after: string
}
export interface SearchResult {
	total: number
	scenes: { sceneId: SceneId; count: number }[] // scenes with matches, manuscript order
	first: SearchHit[] // up to the requested limit
}
export type SnapshotKind = 'manual' | 'auto' | 'pre-restore' | 'pre-merge'
export interface SnapshotMeta {
	id: SnapshotId
	sceneId: SceneId
	createdAt: number
	kind: SnapshotKind
	name: string | null
	words: number
}
export interface Bookmark {
	id: string
	sceneId: SceneId
	offset: number
	label: string
	createdAt: number
}
