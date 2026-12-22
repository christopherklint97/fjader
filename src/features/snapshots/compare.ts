// The comparison of two versions of a scene (docs/specs/11-snapshots.md): word-level, paragraph
// by paragraph, on the two plain texts.
import { diffArrays, diffWords } from 'diff'
import { docFromYdoc, ydocFromStored } from '../../model/convert'
import { plainText } from '../../model/text'
import type { Project } from '../../project'
import type { SnapshotMeta } from '../../storage/protocol'

export interface Part {
	kind: 'same' | 'removed' | 'added'
	text: string
}

export type Change =
	/** Unchanged paragraphs, collapsed. */
	| { kind: 'skipped'; paragraphs: number }
	/** A paragraph that differs. `change` says whether it exists only before (removed), only
	 * after (added) or in both with different words (changed). */
	| { kind: 'paragraph'; change: 'changed' | 'added' | 'removed'; parts: Part[] }

/** Past this many word edits in one paragraph the paragraph is shown as removed and added. */
const MAX_WORD_EDITS = 2000

function wordParts(before: string, after: string): Part[] {
	const diff = diffWords(before, after, { maxEditLength: MAX_WORD_EDITS })
	if (!diff) {
		return [
			{ kind: 'removed', text: before },
			{ kind: 'added', text: after },
		]
	}
	return diff.map((d) => ({
		kind: d.added ? 'added' : d.removed ? 'removed' : 'same',
		text: d.value,
	}))
}

/** What changed from `before` to `after`, in order. Paragraphs are the lines of the texts. */
export function compareTexts(before: string, after: string): Change[] {
	const changes: Change[] = []
	let skipped = 0
	const flush = () => {
		if (skipped > 0) changes.push({ kind: 'skipped', paragraphs: skipped })
		skipped = 0
	}
	const hunks = diffArrays(before.split('\n'), after.split('\n'))
	for (let i = 0; i < hunks.length; i++) {
		const hunk = hunks[i]
		if (!hunk) continue
		if (!hunk.added && !hunk.removed) {
			skipped += hunk.value.length
			continue
		}
		flush()
		// A run of removed paragraphs followed by added ones: the first of each pair is the same
		// paragraph, edited.
		const next = hunks[i + 1]
		const removed = hunk.removed ? hunk.value : []
		const added = hunk.added ? hunk.value : next?.added ? next.value : []
		if (hunk.removed && next?.added) i++
		const pairs = Math.min(removed.length, added.length)
		for (let k = 0; k < pairs; k++) {
			changes.push({
				kind: 'paragraph',
				change: 'changed',
				parts: wordParts(removed[k] as string, added[k] as string),
			})
		}
		for (const text of removed.slice(pairs)) {
			changes.push({ kind: 'paragraph', change: 'removed', parts: [{ kind: 'removed', text }] })
		}
		for (const text of added.slice(pairs)) {
			changes.push({ kind: 'paragraph', change: 'added', parts: [{ kind: 'added', text }] })
		}
	}
	flush()
	return changes
}

/** A snapshot against the current text of its scene. Throws when the snapshot or the scene
 * cannot be read. */
export async function compareWithCurrent(
	project: Project,
	snapshot: SnapshotMeta,
): Promise<Change[]> {
	const { state } = await project.storage.getSnapshot(snapshot.id)
	const old = ydocFromStored(state, [])
	let before: string
	try {
		before = plainText(docFromYdoc(old, project.profile))
	} finally {
		old.destroy()
	}
	const scene = await project.scenes.acquire(snapshot.sceneId)
	let after: string
	try {
		after = plainText(docFromYdoc(scene.ydoc, project.profile))
	} finally {
		project.scenes.release(snapshot.sceneId)
	}
	return compareTexts(before, after)
}
