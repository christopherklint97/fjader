// Provenance rules (architecture.md section 4.3), enforced after every transaction:
//
// 1. A change inside an `ai` span (text inserted strictly inside it, or part of it deleted)
//    turns the whole contiguous span with that `gen` into `ai-edited`; text inserted inside a
//    span takes the span's mark.
// 2. An `ai` or `ai-edited` span never becomes typed, and `ai-edited` never becomes `ai`. Only
//    deleting the text removes the mark.
// 3. Formatting changes do not change the origin.
//
// Typing at either edge of a span gives typed text because the mark is not inclusive.
import type { Mark, MarkType, Node as PMNode } from 'prosemirror-model'
import { Plugin, PluginKey, type Transaction } from 'prosemirror-state'
import { AddMarkStep, Mapping, RemoveMarkStep } from 'prosemirror-transform'

export type Origin = 'ai' | 'ai-edited'

export const provenanceKey = new PluginKey('provenance')

/** A range of the final document that must carry a mark. */
interface Restore {
	from: number
	to: number
	mark: Mark
}

/** A position in the final document next to or inside a span whose gen must become edited. */
interface Edited {
	pos: number
	gen: string
}

function provenanceOf(marks: readonly Mark[], type: MarkType): Mark | null {
	return marks.find((m) => m.type === type) ?? null
}

function markBefore(doc: PMNode, pos: number, type: MarkType): Mark | null {
	const node = doc.resolve(pos).nodeBefore
	return node?.isText ? provenanceOf(node.marks, type) : null
}

function markAfter(doc: PMNode, pos: number, type: MarkType): Mark | null {
	const node = doc.resolve(pos).nodeAfter
	return node?.isText ? provenanceOf(node.marks, type) : null
}

/** The gens of the provenance marks on text between from and to. */
function gensBetween(doc: PMNode, from: number, to: number, type: MarkType): Set<string> {
	const gens = new Set<string>()
	if (from < to) {
		doc.nodesBetween(from, to, (node) => {
			const mark = node.isText ? provenanceOf(node.marks, type) : null
			if (mark) gens.add(mark.attrs.gen as string)
		})
	}
	return gens
}

/** The run of children of a text block with a provenance mark of this gen that contains or
 * touches the content offset at, as content offsets. */
function runIn(
	block: PMNode,
	at: number,
	gen: string,
	type: MarkType,
): { from: number; to: number } | null {
	let run: { from: number; to: number } | null = null
	let offset = 0
	for (let i = 0; i < block.childCount; i++) {
		const child = block.child(i)
		const end = offset + child.nodeSize
		if (provenanceOf(child.marks, type)?.attrs.gen === gen) {
			if (run && run.to === offset) run.to = end
			else run = { from: offset, to: end }
		} else {
			if (run && run.from <= at && at <= run.to) break
			run = null
		}
		offset = end
	}
	if (!run || run.from > at || at > run.to) return null
	return run
}

/** The whole contiguous span of this gen that contains or touches pos. It continues into the
 * text block before when it starts at the start of its block and the block before ends with
 * the same gen, and likewise forwards. A scene break or an empty block ends it. */
function spanAround(
	doc: PMNode,
	pos: number,
	gen: string,
	type: MarkType,
): { from: number; to: number } | null {
	const $pos = doc.resolve(pos)
	if (!$pos.parent.inlineContent) return null
	const run = runIn($pos.parent, pos - $pos.start(), gen, type)
	if (!run) return null
	const span = { from: $pos.start() + run.from, to: $pos.start() + run.to }
	const atStart = run.from === 0
	const atEnd = run.to === $pos.parent.content.size
	if (!atStart && !atEnd) return span

	// Text blocks and leaf blocks in document order, with the position of their content.
	const lines: { node: PMNode; start: number }[] = []
	doc.descendants((node, nodePos) => {
		if (node.isTextblock || (node.isBlock && node.isLeaf)) {
			lines.push({ node, start: nodePos + 1 })
			return false
		}
		return true
	})
	const index = lines.findIndex((line) => line.start === $pos.start())
	if (atStart) {
		for (let i = index - 1; i >= 0; i--) {
			const { node, start } = lines[i] as { node: PMNode; start: number }
			const size = node.content.size
			const before = node.isTextblock && size > 0 ? runIn(node, size, gen, type) : null
			if (!before || before.to !== size) break
			span.from = start + before.from
			if (before.from !== 0) break
		}
	}
	if (atEnd) {
		for (let i = index + 1; i < lines.length; i++) {
			const { node, start } = lines[i] as { node: PMNode; start: number }
			const after = node.isTextblock && node.content.size > 0 ? runIn(node, 0, gen, type) : null
			if (after?.from !== 0) break
			span.to = start + after.to
			if (after.to !== node.content.size) break
		}
	}
	return span
}

/** True when `next` may replace `prev` on the same text under rule 2. */
function allowedChange(prev: Mark, next: Mark | null): boolean {
	if (!next) return false
	if (next.attrs.gen !== prev.attrs.gen) return false
	return !(prev.attrs.origin === 'ai-edited' && next.attrs.origin === 'ai')
}

export function provenancePlugin(): Plugin {
	return new Plugin({
		key: provenanceKey,
		appendTransaction(transactions, _oldState, newState) {
			const type = newState.schema.marks.provenance
			if (!type || !transactions.some((tr) => tr.docChanged)) return null

			const mapping = new Mapping()
			for (const tr of transactions) for (const map of tr.mapping.maps) mapping.appendMap(map)

			const restores: Restore[] = []
			const inserted: Restore[] = []
			const edited: Edited[] = []
			let index = 0
			for (const tr of transactions) {
				tr.steps.forEach((step, i) => {
					const before = tr.docs[i] as PMNode
					const rest = mapping.slice(index + 1)
					index++

					// Rule 2: a mark step never removes or downgrades a provenance mark.
					if (
						(step instanceof RemoveMarkStep || step instanceof AddMarkStep) &&
						step.mark.type === type
					) {
						const next = step instanceof AddMarkStep ? step.mark : null
						before.nodesBetween(step.from, step.to, (node, pos) => {
							const prev = node.isText ? provenanceOf(node.marks, type) : null
							if (!prev || allowedChange(prev, next)) return
							const from = rest.map(Math.max(pos, step.from), 1)
							const to = rest.map(Math.min(pos + node.nodeSize, step.to), -1)
							if (from < to) restores.push({ from, to, mark: prev })
						})
						return
					}

					// Rule 1: text changes inside or across a span.
					step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
						const left = markBefore(before, oldStart, type)
						const right = markAfter(before, oldEnd, type)
						if (left && right && left.attrs.gen === right.attrs.gen) {
							const gen = left.attrs.gen as string
							const from = rest.map(newStart, 1)
							const to = rest.map(newEnd, -1)
							if (from < to) {
								inserted.push({ from, to, mark: type.create({ origin: 'ai-edited', gen }) })
							}
							if (oldStart < oldEnd || newStart < newEnd) {
								edited.push({ pos: rest.map(newStart, -1), gen })
								edited.push({ pos: rest.map(newEnd, 1), gen })
							}
							return
						}
						const deleted = gensBetween(before, oldStart, oldEnd, type)
						if (left && deleted.has(left.attrs.gen as string)) {
							edited.push({ pos: rest.map(newStart, -1), gen: left.attrs.gen as string })
						}
						if (right && deleted.has(right.attrs.gen as string)) {
							edited.push({ pos: rest.map(newEnd, 1), gen: right.attrs.gen as string })
						}
					})
				})
			}
			if (restores.length === 0 && inserted.length === 0 && edited.length === 0) return null

			const tr = newState.tr
			for (const { from, to, mark } of restores) restoreMark(tr, from, to, mark)
			for (const { from, to, mark } of inserted) tr.addMark(from, to, mark)
			for (const { pos, gen } of edited) {
				const span = spanAround(tr.doc, pos, gen, type)
				if (span) tr.addMark(span.from, span.to, type.create({ origin: 'ai-edited', gen }))
			}
			if (!tr.docChanged) return null
			return tr.setMeta(provenanceKey, true)
		},
	})
}

/** Puts mark back on the text between from and to wherever the text's current provenance mark
 * is not an allowed successor of it. */
function restoreMark(tr: Transaction, from: number, to: number, mark: Mark): void {
	const ranges: { from: number; to: number }[] = []
	tr.doc.nodesBetween(from, to, (node, pos) => {
		if (!node.isText) return
		if (allowedChange(mark, provenanceOf(node.marks, mark.type))) return
		ranges.push({ from: Math.max(pos, from), to: Math.min(pos + node.nodeSize, to) })
	})
	for (const range of ranges) tr.addMark(range.from, range.to, mark)
}
