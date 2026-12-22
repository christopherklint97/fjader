// Reads a project into a plain structure that does not depend on DOCX, so later exporters can
// reuse it (docs/specs/14-docx-export.md, "Contracts provided").
import { docFromYdoc, ydocFromStored } from '../../model/convert'
import type { FormatProfile } from '../../model/profile'
import { statsOf } from '../../model/text'
import type { NodeId, NodeRow, ProjectMeta, SceneId } from '../../model/types'
import type { StoredDoc } from '../../storage/protocol'

export { roundedWords, wordCountLabel } from './count'

export interface PMNodeJSON {
	type: string
	attrs?: Record<string, unknown>
	content?: PMNodeJSON[]
	text?: string
	marks?: { type: string; attrs?: Record<string, unknown> }[]
}
export interface ManuscriptChapter {
	title: string
	scenes: PMNodeJSON[]
}
export interface ManuscriptPart {
	title: string
	chapters: ManuscriptChapter[]
}
export interface Manuscript {
	parts: ManuscriptPart[]
	words: number
	kind: 'story' | 'novel'
}

/** The part of a Project that the export reads. Project (src/project) satisfies it. */
export interface ManuscriptSource {
	profile: FormatProfile
	storage: { openDocs(sceneIds: SceneId[]): Promise<StoredDoc[]> }
	store: {
		meta(): ProjectMeta
		children(parentId: NodeId | null): readonly NodeRow[]
	}
}

const GROUP = 50
const SLICE_MS = 20

/** Lets the browser paint and handle input; used between scenes so that no frame is long. */
const yieldToBrowser = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** The scenes of a folder and everything below it, in tree order. */
function scenesBelow(source: ManuscriptSource, folderId: NodeId, into: NodeRow[]): void {
	for (const child of source.store.children(folderId)) {
		if (child.kind === 'scene') into.push(child)
		else scenesBelow(source, child.id, into)
	}
}

/** How many live scenes are at or below each folder. */
function sceneCounts(source: ManuscriptSource): Map<NodeId, number> {
	const counts = new Map<NodeId, number>()
	const count = (parentId: NodeId | null): number => {
		let total = 0
		for (const child of source.store.children(parentId)) {
			if (child.kind === 'scene') total++
			else {
				const n = count(child.id)
				counts.set(child.id, n)
				total += n
			}
		}
		return total
	}
	count(null)
	return counts
}

interface Plan {
	title: string
	chapters: { title: string; scenes: NodeRow[] }[]
}

/** Decides the parts and chapters from the tree. A folder that contains folders (with scenes
 * below them) is a part, and what is inside it is read the same way; any other folder with
 * scenes is a chapter, with every scene below it. Scenes beside chapters form an untitled chapter at their
 * place. Folders with no scenes below them are ignored. */
function plan(source: ManuscriptSource, counts: Map<NodeId, number>): Plan[] {
	const parts: Plan[] = []
	let part: Plan | null = null
	let run: NodeRow[] = []

	const current = (): Plan => {
		if (!part) {
			part = { title: '', chapters: [] }
			parts.push(part)
		}
		return part
	}
	const flush = () => {
		if (run.length) current().chapters.push({ title: '', scenes: run })
		run = []
	}
	const visit = (parentId: NodeId | null) => {
		for (const child of source.store.children(parentId)) {
			if (child.kind === 'scene') {
				run.push(child)
			} else if ((counts.get(child.id) ?? 0) > 0) {
				flush()
				const isPart = source.store
					.children(child.id)
					.some((row) => row.kind === 'folder' && (counts.get(row.id) ?? 0) > 0)
				if (!isPart) {
					const scenes: NodeRow[] = []
					scenesBelow(source, child.id, scenes)
					current().chapters.push({ title: child.title, scenes })
				} else {
					part = { title: child.title, chapters: [] }
					parts.push(part)
					visit(child.id)
					flush()
					part = null
				}
			}
		}
	}
	visit(null)
	flush()
	return parts.filter((p) => p.chapters.length > 0)
}

/** Reads the live manuscript: parts, chapters and the scenes' documents as ProseMirror JSON.
 * Trashed nodes are not read. onProgress counts scenes. */
export async function readManuscript(
	source: ManuscriptSource,
	onProgress: (done: number, total: number) => void,
	signal?: AbortSignal,
): Promise<Manuscript> {
	const counts = sceneCounts(source)
	const plans = plan(source, counts)
	const kind = [...counts.values()].some((n) => n > 0) ? 'novel' : 'story'
	const ids = plans.flatMap((p) => p.chapters.flatMap((c) => c.scenes.map((s) => s.id)))
	const docs = new Map<SceneId, PMNodeJSON>()
	let words = 0
	onProgress(0, ids.length)
	for (let i = 0; i < ids.length; i += GROUP) {
		signal?.throwIfAborted()
		const group = ids.slice(i, i + GROUP)
		let sliceStart = performance.now()
		for (const stored of await source.storage.openDocs(group)) {
			if (performance.now() - sliceStart > SLICE_MS) {
				await yieldToBrowser()
				signal?.throwIfAborted()
				sliceStart = performance.now()
			}
			const doc = docFromYdoc(ydocFromStored(stored.state, stored.updates), source.profile)
			words += statsOf(doc).words
			docs.set(stored.sceneId, doc.toJSON() as PMNodeJSON)
		}
		onProgress(Math.min(i + GROUP, ids.length), ids.length)
	}
	const parts = plans.map((p) => ({
		title: p.title,
		chapters: p.chapters.map((c) => ({
			title: c.title,
			scenes: c.scenes.flatMap((s) => {
				const doc = docs.get(s.id)
				return doc ? [doc] : []
			}),
		})),
	}))
	return { parts, words, kind }
}
