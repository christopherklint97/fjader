// Changes to a selection that spans scenes (docs/specs/07-cross-scene-editing.md, "Editing a
// selection that spans scenes"): each scene the selection touches is changed with
// SceneStore.apply, all inside one UndoCoordinator group, so that one Undo reverts the whole
// change. Text is removed from each scene; no scene is removed and the two ends are not joined.
import type { MarkType, Slice } from 'prosemirror-model'
import { Transform } from 'prosemirror-transform'
import type { ScenePart } from '../../model/clipboard'
import { docFromYdoc } from '../../model/convert'
import type { FormatProfile } from '../../model/profile'
import { offsetAtPos, posAtOffset } from '../../model/text'
import type { Position, SceneId } from '../../model/types'
import type { SceneStore, UndoCoordinator } from '../../project/types'

export interface EditDeps {
	scenes: Pick<SceneStore, 'apply' | 'acquire' | 'release' | 'prefetch'>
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

/** Loads the parts' scenes in one request and holds them in memory while fn runs, so that the
 * changes to them do not each wait for their own load. */
async function holding<T>(
	deps: EditDeps,
	parts: readonly Part[],
	fn: () => Promise<T>,
): Promise<T> {
	const ids = parts.map((part) => part.sceneId)
	deps.scenes.prefetch(ids)
	const held: SceneId[] = []
	try {
		await Promise.all(
			ids.map(async (id) => {
				await deps.scenes.acquire(id)
				held.push(id)
			}),
		)
		return await fn()
	} finally {
		for (const id of held) deps.scenes.release(id)
	}
}

/** Removes the parts' text and inserts `insert` where the first part begins. Returns the caret's
 * place afterwards: after the inserted content, or where the selection began. */
export async function replaceParts(
	deps: EditDeps,
	parts: readonly Part[],
	insert: Insert,
): Promise<Position | null> {
	const first = parts[0]
	if (!first) return null
	let caret: Position = { sceneId: first.sceneId, offset: first.part.from ?? 0 }
	const empty = deps.profile.schema.topNodeType.createAndFill()
	if (!empty) throw new Error(`profile ${deps.profile.id} has no empty document`)
	await holding(deps, parts, () =>
		deps.undo.group(async () => {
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

/** Inserts at pos; returns the position after what was inserted. */
function insertAt(tr: Transform, pos: number, insert: Insert): number {
	if (!insert || !tr.doc.resolve(pos).parent.inlineContent) return pos
	if ('text' in insert) {
		if (!insert.text) return pos
		const marks = tr.doc.resolve(pos).marks()
		tr.insert(pos, tr.doc.type.schema.text(insert.text, marks))
		return pos + insert.text.length
	}
	if ('split' in insert) {
		tr.split(pos)
		return pos + 2
	}
	const before = tr.steps.length
	tr.replace(pos, pos, insert.slice)
	// The end of what was inserted: pos mapped forward through the new steps only.
	return tr.mapping.slice(before).map(pos, 1)
}

/** True when every character in the parts carries the mark (then the toggle removes it). */
async function allMarked(deps: EditDeps, parts: readonly Part[], type: MarkType): Promise<boolean> {
	for (const { sceneId, part } of parts) {
		const scene = await deps.scenes.acquire(sceneId)
		try {
			const doc = docFromYdoc(scene.ydoc, deps.profile)
			const from = part.from === null ? 0 : posAtOffset(doc, part.from)
			const to = part.to === null ? doc.content.size : posAtOffset(doc, part.to)
			let all = true
			doc.nodesBetween(from, to, (node) => {
				if (node.isText && !type.isInSet(node.marks)) all = false
				return all
			})
			if (!all) return false
		} finally {
			deps.scenes.release(sceneId)
		}
	}
	return true
}

/** Toggles a mark on the parts: removes it when all their text has it, adds it otherwise. */
export async function toggleMarkParts(
	deps: EditDeps,
	parts: readonly Part[],
	type: MarkType,
): Promise<void> {
	await holding(deps, parts, async () => {
		const remove = await allMarked(deps, parts, type)
		await deps.undo.group(async () => {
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
