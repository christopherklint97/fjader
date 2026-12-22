// Bookmarks (docs/specs/10-navigation.md). A bookmark's offset is the start of the paragraph that
// held the caret; it is not adjusted when text before it changes, and going to one clamps it to
// the scene (architecture.md section 4.4, done by the editor).
import { docFromYdoc } from '../../model/convert'
import { plainText } from '../../model/text'
import type { SceneId } from '../../model/types'
import type { Project } from '../../project'
import type { Bookmark, StorageClient } from '../../storage/protocol'

export const EXCERPT_WORDS = 8
export const EXCERPT_CHARS = 70

/** The paragraph (line of the plain text) holding an offset: where it starts and ends. An
 * offset on a line break belongs to the paragraph before it. */
export function paragraphRange(text: string, offset: number): { start: number; end: number } {
	const at = Math.min(Math.max(0, offset), text.length)
	const start = at === 0 ? 0 : text.lastIndexOf('\n', at - 1) + 1
	const next = text.indexOf('\n', start)
	return { start, end: next === -1 ? text.length : next }
}

/** The first words of the paragraph starting at an offset, or '' when it is empty. */
export function excerptAt(text: string, offset: number): string {
	const { start, end } = paragraphRange(text, offset)
	const words = text.slice(start, end).split(/\s+/).filter(Boolean)
	const head = words.slice(0, EXCERPT_WORDS).join(' ')
	const cut = head.length > EXCERPT_CHARS ? head.slice(0, EXCERPT_CHARS).trimEnd() : head
	return cut.length < words.join(' ').length ? `${cut}…` : cut
}

/** The plain text of a scene as the editor shows it. */
export async function sceneText(project: Project, sceneId: SceneId): Promise<string> {
	const scene = await project.scenes.acquire(sceneId)
	try {
		return plainText(docFromYdoc(scene.ydoc, project.profile))
	} finally {
		project.scenes.release(sceneId)
	}
}

// Toggles run one at a time per project, so that two quick presses read what the first wrote.
const queues = new WeakMap<StorageClient, Promise<unknown>>()
function serialized<T>(storage: StorageClient, job: () => Promise<T>): Promise<T> {
	const run = (queues.get(storage) ?? Promise.resolve()).then(job, job)
	queues.set(storage, run)
	return run
}

/** The bookmarks in the paragraph holding the caret. */
function inParagraph(marks: Bookmark[], sceneId: SceneId, text: string, offset: number) {
	const { start, end } = paragraphRange(text, offset)
	// A bookmark past the end of a scene that has shrunk counts as at its end.
	return marks.filter((b) => {
		const offset = Math.min(b.offset, text.length)
		return b.sceneId === sceneId && offset >= start && offset <= end
	})
}

export type ToggleResult = 'added' | 'removed' | 'none'

/** Adds a bookmark at the caret's paragraph, or removes the ones it already has. 'none' when the
 * caret is not in a live scene. */
export function toggleBookmark(project: Project, now = Date.now()): Promise<ToggleResult> {
	const { navigator, storage, store } = project
	return serialized(storage, async () => {
		const at = navigator.current()
		if (!at || store.node(at.sceneId)?.kind !== 'scene') return 'none'
		const text = await sceneText(project, at.sceneId)
		const existing = inParagraph(await storage.listBookmarks(), at.sceneId, text, at.offset)
		if (existing.length > 0) {
			for (const b of existing) await storage.deleteBookmark(b.id)
			return 'removed'
		}
		await storage.putBookmark({
			id: crypto.randomUUID(),
			sceneId: at.sceneId,
			offset: paragraphRange(text, at.offset).start,
			label: '',
			createdAt: now,
		})
		return 'added'
	})
}

/** True when the caret's paragraph has a bookmark among marks. */
export async function caretHasBookmark(project: Project, marks: Bookmark[]): Promise<boolean> {
	const at = project.navigator.current()
	if (!at || marks.every((b) => b.sceneId !== at.sceneId)) return false
	return inParagraph(marks, at.sceneId, await sceneText(project, at.sceneId), at.offset).length > 0
}

export interface BookmarkEntry {
	bookmark: Bookmark
	sceneTitle: string
	/** The first words of the bookmarked paragraph. */
	excerpt: string
}

/** The bookmarks of live scenes with what the menu shows for each. Reads the text of the scenes
 * of bookmarks that have no label. */
export async function loadEntries(project: Project): Promise<BookmarkEntry[]> {
	const marks = await project.storage.listBookmarks()
	const texts = new Map<SceneId, Promise<string>>()
	return Promise.all(
		marks.map(async (bookmark) => {
			let excerpt = ''
			if (bookmark.label === '') {
				let text = texts.get(bookmark.sceneId)
				if (!text) {
					text = sceneText(project, bookmark.sceneId).catch(() => '')
					texts.set(bookmark.sceneId, text)
				}
				excerpt = excerptAt(await text, bookmark.offset)
			}
			return { bookmark, sceneTitle: project.store.node(bookmark.sceneId)?.title ?? '', excerpt }
		}),
	)
}

/** Gives a bookmark a label ('' to go back to the excerpt). Reads the bookmark again first, so that
 * one deleted since the menu was drawn stays deleted. False when it is gone. */
export function renameBookmark(project: Project, id: string, label: string): Promise<boolean> {
	const { storage } = project
	return serialized(storage, async () => {
		const current = (await storage.listBookmarks()).find((b) => b.id === id)
		if (!current) return false
		await storage.putBookmark({ ...current, label })
		return true
	})
}

export function goToBookmark(project: Project, b: Bookmark): void {
	project.navigator.goTo({ sceneId: b.sceneId, offset: b.offset }, { focus: true })
}
