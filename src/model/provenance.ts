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

/** The run of text with a provenance mark of this gen that contains or touches pos, within one
 * text block. */
function spanAround(
	doc: PMNode,
	pos: number,
	gen: string,
	type: MarkType,
): { from: number; to: number } | null {
	const $pos = doc.resolve(pos)
	const parent = $pos.parent
	if (!parent.inlineContent) return null
	const base = $pos.start()
	const at = pos - base
	let run: { from: number; to: number } | null = null
	let offset = 0
	for (let i = 0; i < parent.childCount; i++) {
		const child = parent.child(i)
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
	return { from: base + run.from, to: base + run.to }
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
