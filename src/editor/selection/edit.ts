// Changes to a selection that spans scenes (docs/specs/07-cross-scene-editing.md, "Editing a
// selection that spans scenes"): each scene the selection touches is changed with
// SceneStore.apply, all inside one UndoCoordinator group, so that one Undo reverts the whole
// change, and inside SceneStore.together, so that storage keeps all of it or none. Text is removed
// from each scene; no scene is removed and the two ends are not joined.
import type { MarkType, Node as PMNode, Slice } from 'prosemirror-model'
import { Transform } from 'prosemirror-transform'
import type { ScenePart } from '../../model/clipboard'
import { docFromYdoc } from '../../model/convert'
import type { FormatProfile } from '../../model/profile'
import { offsetAtPos, posAtOffset } from '../../model/text'
import type { Position, SceneId } from '../../model/types'
import type { SceneStore, UndoCoordinator } from '../../project/types'

export interface EditDeps {
	scenes: Pick<SceneStore, 'apply' | 'acquire' | 'release' | 'prefetch' | 'together'>
	undo: Pick<UndoCoordinator, 'group'>
	profile: FormatProfile
}

export interface Part {
	sceneId: SceneId
	part: ScenePart
}

/** What replaces the selection: typed text (with the marks at the caret, as typing would), a
 * paragraph break, pasted content, or nothing. */
export type Insert = { text: string } | { split: true } | { slice: Slice } | null

/** Why a change was refused before anything in it was stored: a scene could not be loaded, or
 * cannot be read (from a newer version, or damaged), or the selection no longer holds (`valid`
 * said so). */
export class EditRefused extends Error {
	constructor(
		readonly reason: 'load' | 'unreadable' | 'stale',
		message: string,
	) {
		super(message)
		this.name = 'EditRefused'
	}
}

export interface EditOptions {
	/** Asked once every scene is loaded, before anything is changed: false refuses the change
	 * (the selection's offsets no longer hold). */
	valid?: () => boolean
}

/** Loads the parts' scenes in one request, holds them in memory and reads each while fn runs, so
 * that the changes to them do not each wait for their own load, and so that a scene that cannot
 * be loaded or read refuses the whole change before any of it is made. fn gets the documents. */
async function holding<T>(
	deps: EditDeps,
	parts: readonly Part[],
	options: EditOptions,
	fn: (docs: ReadonlyMap<SceneId, PMNode>) => Promise<T>,
): Promise<T> {
	const ids = parts.map((part) => part.sceneId)
	deps.scenes.prefetch(ids)
	const loads = await Promise.allSettled(ids.map((id) => deps.scenes.acquire(id)))
	try {
		const failed = loads.find((load) => load.status === 'rejected')
		if (failed) {
			throw new EditRefused('load', `a scene could not be loaded: ${String(failed.reason)}`)
		}
		const docs = new Map<SceneId, PMNode>()
		for (const load of loads) {
			if (load.status !== 'fulfilled') continue
			const { sceneId, ydoc } = load.value
			try {
				docs.set(sceneId, docFromYdoc(ydoc, deps.profile))
			} catch (error) {
				throw new EditRefused('unreadable', `${sceneId} cannot be read: ${String(error)}`)
			}
		}
		if (options.valid && !options.valid()) {
			throw new EditRefused('stale', 'the selection changed before the change was made')
		}
		return await fn(docs)
	} finally {
		// Every scene that loaded, also when another did not.
		for (const load of loads)
			if (load.status === 'fulfilled') deps.scenes.release(load.value.sceneId)
	}
}

/** Runs the change as one undo step, its updates stored together (one storage transaction). */
const change = (deps: EditDeps, fn: () => Promise<void>) =>
	deps.scenes.together(() => deps.undo.group(fn))

/** Removes the parts' text and inserts `insert` where the first part begins. Returns the caret's
 * place afterwards: after the inserted content, or where the selection began. Throws EditRefused
 * when nothing was changed. */
export async function replaceParts(
	deps: EditDeps,
	parts: readonly Part[],
	insert: Insert,
	options: EditOptions = {},
): Promise<Position | null> {
	const first = parts[0]
	if (!first) return null
	let caret: Position = { sceneId: first.sceneId, offset: first.part.from ?? 0 }
	const empty = deps.profile.schema.topNodeType.createAndFill()
	if (!empty) throw new Error(`profile ${deps.profile.id} has no empty document`)
	await holding(deps, parts, options, () =>
		change(deps, async () => {
			for (const [index, { sceneId, part }] of parts.entries()) {
				await deps.scenes.apply(sceneId, 'edit', (doc) => {
					const tr = new Transform(doc)
					if (part.from === null && part.to === null) {
						// Wholly selected: left empty (one empty paragraph), not removed.
						tr.replaceWith(0, doc.content.size, empty.content)
					} else {
						const from = part.from === null ? 0 : posAtOffset(doc, part.from)
						const to = part.to === null ? doc.content.size : posAtOffset(doc, part.to)
						if (to > from) tr.delete(from, to)
					}
					if (index === 0) {
						const at =
							part.from === null ? 1 : Math.min(posAtOffset(doc, part.from), tr.doc.content.size)
						const end = insertAt(tr, at, insert)
						caret = { sceneId, offset: offsetAtPos(tr.doc, end) }
					}
					return tr
				})
			}
		}),
	)
	return caret
}

/** Inserts at pos; returns the position after what was inserted. Between blocks (the selection
 * began at a scene break), the input goes into the text block that follows, or into a new
 * paragraph when none does. */
function insertAt(tr: Transform, pos: number, insert: Insert): number {
	if (!insert) return pos
	if ('text' in insert && !insert.text) return pos
	let at = pos
	let made = false
	if (!tr.doc.resolve(at).parent.inlineContent) {
		const after = tr.doc.resolve(at).nodeAfter
		if (!after?.isTextblock) {
			const paragraph = tr.doc.type.schema.nodes.paragraph
			if (!paragraph) return pos
			tr.insert(at, paragraph.create())
			made = true
		}
		at += 1
	}
	if ('text' in insert) {
		const marks = tr.doc.resolve(at).marks()
		tr.insert(at, tr.doc.type.schema.text(insert.text, marks))
		return at + insert.text.length
	}
	if ('split' in insert) {
		// A new paragraph is itself the break.
		if (made) return at
		tr.split(at)
		return at + 2
	}
	const before = tr.steps.length
	tr.replace(at, at, insert.slice)
	// The end of what was inserted: at mapped forward through the new steps only.
	return tr.mapping.slice(before).map(at, 1)
}

/** True when every character in the parts carries the mark (then the toggle removes it). */
function allMarked(
	docs: ReadonlyMap<SceneId, PMNode>,
	parts: readonly Part[],
	type: MarkType,
): boolean {
	for (const { sceneId, part } of parts) {
		const doc = docs.get(sceneId)
		if (!doc) continue
		const from = part.from === null ? 0 : posAtOffset(doc, part.from)
		const to = part.to === null ? doc.content.size : posAtOffset(doc, part.to)
		let all = true
		doc.nodesBetween(from, to, (node) => {
			if (node.isText && !type.isInSet(node.marks)) all = false
			return all
		})
		if (!all) return false
	}
	return true
}

/** Toggles a mark on the parts: removes it when all their text has it, adds it otherwise. Throws
 * EditRefused when nothing was changed. */
export async function toggleMarkParts(
	deps: EditDeps,
	parts: readonly Part[],
	type: MarkType,
	options: EditOptions = {},
): Promise<void> {
	await holding(deps, parts, options, async (docs) => {
		const remove = allMarked(docs, parts, type)
		await change(deps, async () => {
			for (const { sceneId, part } of parts) {
				await deps.scenes.apply(sceneId, 'edit', (doc) => {
					const tr = new Transform(doc)
					const from = part.from === null ? 0 : posAtOffset(doc, part.from)
					const to = part.to === null ? doc.content.size : posAtOffset(doc, part.to)
					if (to <= from) return tr
					if (remove) tr.removeMark(from, to, type)
					else tr.addMark(from, to, type.create())
					return tr
				})
			}
		})
	})
}
