// Reads a project into a plain structure that does not depend on DOCX, so later exporters can
// reuse it (docs/specs/14-docx-export.md, "Contracts provided").
import { docFromYdoc, ydocFromStored } from '../../model/convert'
import type { FormatProfile } from '../../model/profile'
import { statsOf } from '../../model/text'
import type { NodeId, NodeRow, ProjectMeta, SceneId } from '../../model/types'
import type { StoredDoc } from '../../storage/protocol'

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

function hasFolder(source: ManuscriptSource, parentId: NodeId | null): boolean {
	return source.store.children(parentId).some((row) => row.kind === 'folder')
}

interface Plan {
	title: string
	chapters: { title: string; scenes: NodeRow[] }[]
}

/** Decides the parts and chapters from the tree. A folder that contains folders is a part; any
 * other folder is a chapter. Scenes beside chapter folders form an untitled chapter at their
 * place. Below a part, a folder is always one chapter holding every scene under it. */
function plan(source: ManuscriptSource): Plan[] {
	const parts: Plan[] = []
	let loose: Plan | null = null // the untitled part collecting top-level chapters and scenes
	let run: NodeRow[] | null = null // the open untitled chapter of scenes

	const closeRun = (into: Plan) => {
		if (run?.length) into.chapters.push({ title: '', scenes: run })
		run = null
	}
	const ensureLoose = (): Plan => {
		if (!loose) {
			loose = { title: '', chapters: [] }
			parts.push(loose)
		}
		return loose
	}

	for (const row of source.store.children(null)) {
		if (row.kind === 'scene') {
			run ??= []
			run.push(row)
			ensureLoose()
		} else if (hasFolder(source, row.id)) {
			if (loose) closeRun(loose)
			loose = null
			const part: Plan = { title: row.title, chapters: [] }
			parts.push(part)
			for (const child of source.store.children(row.id)) {
				if (child.kind === 'scene') {
					run ??= []
					run.push(child)
				} else {
					closeRun(part)
					const scenes: NodeRow[] = []
					scenesBelow(source, child.id, scenes)
					if (scenes.length) part.chapters.push({ title: child.title, scenes })
				}
			}
			closeRun(part)
		} else {
			const part = ensureLoose()
			closeRun(part)
			const scenes: NodeRow[] = []
			scenesBelow(source, row.id, scenes)
			if (scenes.length) part.chapters.push({ title: row.title, scenes })
		}
	}
	if (loose) closeRun(loose)
	return parts.filter((part) => part.chapters.length > 0 || part.title !== '')
}

/** Reads the live manuscript: parts, chapters and the scenes' documents as ProseMirror JSON.
 * Trashed nodes are not read. onProgress counts scenes. */
export async function readManuscript(
	source: ManuscriptSource,
	onProgress: (done: number, total: number) => void,
	signal?: AbortSignal,
): Promise<Manuscript> {
	const plans = plan(source)
	const kind = hasFolder(source, null) ? 'novel' : 'story'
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

/** The word count the first page prints: rounded to the nearest 100 (a half rounds up), and
 * never below 100 for a text that has words. */
export function roundedWords(words: number): number {
	if (words <= 0) return 0
	return Math.max(100, Math.round(words / 100) * 100)
}

export function wordCountLabel(words: number): string {
	return `about ${roundedWords(words).toLocaleString('en-US')} words`
}
