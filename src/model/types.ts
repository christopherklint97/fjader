// Shared domain types (package 01). Every other package compiles against these; each type is
// defined here or in storage/protocol.ts and nowhere else (architecture.md section 6.3).

export type ProjectId = string // UUID
export type NodeId = string // UUID
export type SceneId = NodeId // the id of a node whose kind is 'scene'
export type SnapshotId = string

export type NodeStatus = 'none' | 'todo' | 'draft' | 'revised' | 'done'

export interface NodeRow {
	id: NodeId
	parentId: NodeId | null
	ord: string
	kind: 'folder' | 'scene'
	title: string
	synopsis: string
	status: NodeStatus
	labels: string[]
	words: number
	chars: number
	blocks: number
	createdAt: number
	updatedAt: number
	trashedAt: number | null
}
export type NodePatch = Partial<Pick<NodeRow, 'title' | 'synopsis' | 'status' | 'labels'>>

export interface Position {
	sceneId: SceneId
	offset: number
}
export interface TextRange {
	start: number
	end: number
}
/** For Navigator.goTo and EditorPane.jumpTo. */
export interface GoOptions {
	select?: { from: Position; to: Position }
	focus?: boolean
}
export interface SceneStats {
	words: number
	chars: number
	blocks: number
}
export interface SearchQuery {
	text: string
	mode: 'text' | 'regex'
	caseSensitive: boolean
	wholeWord: boolean
}

export interface ManuscriptInfo {
	byline: string // the name printed under the title
	contact: string // contact block, one line per line
	surname: string // for the page header
	titleKeyword: string // for the page header
	font: 'modern' | 'classic'
	endMark: boolean // print "END" after the last line
}

export interface ProjectMeta {
	projectId: ProjectId
	title: string
	profile: 'prose'
	lang: string
	createdAt: number
	lastPosition: Position | null
	lastBackupAt: number | null
	changedSinceBackup: boolean
	targetWords: number | null
	targetDaily: number | null
	manuscript: ManuscriptInfo
}
export interface NewProject {
	title: string
	lang: string
}
/** The contents of a project's info.json. */
export interface ProjectInfo {
	id: ProjectId
	title: string
	words: number
	bytes: number
	updatedAt: number
	schemaVersion: number
	/** meta.last_backup_at (package 13); absent in files written before it. */
	lastBackupAt?: number | null
}
