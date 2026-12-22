// An Outline to nodes in a project (docs/specs/15-import.md, "create.ts").
import type { Mark, Node as PMNode } from 'prosemirror-model'
import { stateFromDoc } from '../../model/convert'
import { keysBetween } from '../../model/order'
import { prose } from '../../model/prose'
import { statsOf } from '../../model/text'
import type { NodeRow, ProjectId } from '../../model/types'
import { type OpenProjectOptions, openProject } from '../../project/open'
import type { Project } from '../../project/types'
import { deleteProject, newProjectId } from '../../storage/library'
import type { NewNode } from '../../storage/protocol'
import type { ImportBlock, ImportRun } from './blocks'
import type { Outline } from './split'

const { schema } = prose

function textNodes(runs: ImportRun[]): PMNode[] {
	const nodes: PMNode[] = []
	for (const run of runs) {
		if (run.text === '') continue
		const marks: Mark[] = []
		if (run.em) marks.push(schema.marks.em?.create() as Mark)
		if (run.strong) marks.push(schema.marks.strong?.create() as Mark)
		if (run.underline) marks.push(schema.marks.underline?.create() as Mark)
		if (run.strike) marks.push(schema.marks.strike?.create() as Mark)
		nodes.push(schema.text(run.text, marks))
	}
	return nodes
}

/** The scene document of some blocks. Consecutive block quotes are one quote; a scene with no
 * blocks holds one empty paragraph. Headings deeper than level 3 become level 3. */
export function docFromBlocks(blocks: readonly ImportBlock[]): PMNode {
	const content: PMNode[] = []
	let quote: PMNode[] = []
	const endQuote = () => {
		if (quote.length === 0) return
		content.push(schema.node('blockquote', null, quote))
		quote = []
	}
	for (const block of blocks) {
		if (block.kind === 'blockquote') {
			quote.push(schema.node('paragraph', null, textNodes(block.runs)))
			continue
		}
		endQuote()
		if (block.kind === 'heading') {
			const level = Math.min(3, block.level ?? 1)
			content.push(schema.node('heading', { level }, textNodes(block.runs)))
		} else if (block.kind === 'scenebreak') {
			content.push(schema.node('scene_break'))
		} else if (block.kind === 'paragraph') {
			content.push(schema.node('paragraph', null, textNodes(block.runs)))
		}
	}
	endQuote()
	if (content.length === 0) content.push(schema.node('paragraph'))
	return schema.node('doc', null, content)
}

export interface BuildOptions {
	/** The order key of the last top-level node the nodes go after; null for the start. */
	after: string | null
	signal?: AbortSignal
	onProgress?: (done: number, total: number) => void
}

const yieldToBrowser = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** The nodes of an outline, as top-level children after `options.after`: a folder for each
 * chapter with its scenes in it, or only scenes when the outline is flat. */
export async function buildNodes(outline: Outline, options: BuildOptions): Promise<NewNode[]> {
	const now = Date.now()
	const total = outline.chapters.reduce((n, chapter) => n + chapter.scenes.length, 0)
	const nodes: NewNode[] = []
	let done = 0
	const row = (
		kind: NodeRow['kind'],
		parentId: string | null,
		ord: string,
		title: string,
	): NodeRow => ({
		id: crypto.randomUUID(),
		parentId,
		ord,
		kind,
		title,
		synopsis: '',
		status: 'none',
		labels: [],
		words: 0,
		chars: 0,
		blocks: 0,
		createdAt: now,
		updatedAt: now,
		trashedAt: null,
	})
	const scene = (parentId: string | null, ord: string, title: string, blocks: ImportBlock[]) => {
		const doc = docFromBlocks(blocks)
		const { words, chars, blocks: count } = statsOf(doc)
		nodes.push({
			...row('scene', parentId, ord, title),
			words,
			chars,
			blocks: count,
			state: stateFromDoc(doc),
		})
	}
	const progress = async () => {
		done++
		if (done % 10 !== 0) return
		options.onProgress?.(done, total)
		await yieldToBrowser()
		options.signal?.throwIfAborted()
	}

	if (outline.flat) {
		const scenes = outline.chapters.flatMap((chapter) => chapter.scenes)
		const keys = keysBetween(options.after, null, scenes.length)
		for (const [i, item] of scenes.entries()) {
			scene(null, keys[i] as string, item.title, item.blocks)
			await progress()
		}
	} else {
		const keys = keysBetween(options.after, null, outline.chapters.length)
		for (const [i, chapter] of outline.chapters.entries()) {
			const folder = row('folder', null, keys[i] as string, chapter.title)
			nodes.push(folder)
			const inside = keysBetween(null, null, chapter.scenes.length)
			for (const [j, item] of chapter.scenes.entries()) {
				scene(folder.id, inside[j] as string, item.title, item.blocks)
				await progress()
			}
		}
	}
	options.onProgress?.(total, total)
	return nodes
}

export interface AddOptions {
	/** Options of openProject for a new project (the tests' storage client and lifecycle). */
	open?: OpenProjectOptions
	signal?: AbortSignal
	onProgress?: (done: number, total: number) => void
}

/** The order key of the last top-level node of a project, trashed ones included. */
function lastTopLevel(project: Project): string | null {
	let last: string | null = null
	for (const row of [...project.store.children(null), ...project.store.trashed()]) {
		if (row.parentId === null && (last === null || row.ord > last)) last = row.ord
	}
	return last
}

/** "Add to project": the outline's chapters at the end of the tree; nothing else changes. */
export async function addToProject(
	project: Project,
	outline: Outline,
	options: AddOptions = {},
): Promise<number> {
	const nodes = await buildNodes(outline, { ...options, after: lastTopLevel(project) })
	options.signal?.throwIfAborted()
	await project.store.importNodes(nodes)
	return nodes.filter((node) => node.kind === 'scene').length
}

/** "Create project": a new project holding the outline instead of its empty first scene. The
 * project is closed again when this resolves; the writer's screen opens it. A failure removes
 * what was made. */
export async function createFromOutline(
	title: string,
	lang: string,
	outline: Outline,
	options: AddOptions = {},
): Promise<ProjectId> {
	const id = newProjectId()
	const project = await openProject(id, { title, lang }, options.open)
	try {
		const empty = project.store.manuscript()[0]
		const nodes = await buildNodes(outline, { ...options, after: lastTopLevel(project) })
		options.signal?.throwIfAborted()
		await project.store.importNodes(nodes, { asDayStart: true })
		if (empty) await project.store.purge([empty])
		await project.close()
	} catch (error) {
		await project.close({ discard: true }).catch(() => {})
		await deleteProject(id).catch(() => {})
		throw error
	}
	return id
}
