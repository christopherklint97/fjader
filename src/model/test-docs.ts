// Generated prose documents for unit tests (not imported by app code). Every node type and
// every mark appears; text includes non-ASCII characters and surrogate pairs.
import type { Mark, Node as PMNode } from 'prosemirror-model'
import { prose } from './prose'

const schema = prose.schema

/** Generation ids for tests. */
export const GEN_1 = '00000000-0000-4000-8000-000000000001'
export const GEN_2 = '00000000-0000-4000-8000-000000000002'
export const GEN_9 = '00000000-0000-4000-8000-000000000009'

/** A small seeded random number generator (mulberry32), so failures can be reproduced. */
export function random(seed: number): () => number {
	let a = seed >>> 0
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const PIECES = ['word', ' ', 'två ord', 'ä', '😀', 'x y', '  ', 'end.', 'שלום', '\u00a0']

function pick<T>(rnd: () => number, items: readonly T[]): T {
	return items[Math.floor(rnd() * items.length)] as T
}

function marks(rnd: () => number): Mark[] {
	const result: Mark[] = []
	for (const name of ['em', 'strong', 'underline', 'strike'] as const) {
		if (rnd() < 0.25) result.push(schema.mark(name))
	}
	if (rnd() < 0.3) {
		result.push(
			schema.mark('provenance', {
				origin: rnd() < 0.5 ? 'ai' : 'ai-edited',
				gen: pick(rnd, [GEN_1, GEN_2]),
			}),
		)
	}
	return result
}

function inline(rnd: () => number): PMNode[] {
	const count = Math.floor(rnd() * 6)
	const nodes: PMNode[] = []
	for (let i = 0; i < count; i++) {
		let text = ''
		const length = 1 + Math.floor(rnd() * 4)
		for (let j = 0; j < length; j++) text += pick(rnd, PIECES)
		nodes.push(schema.text(text, marks(rnd)))
	}
	return nodes
}

function block(rnd: () => number): PMNode {
	const r = rnd()
	if (r < 0.45) return schema.node('paragraph', null, inline(rnd))
	if (r < 0.65) {
		const level = 1 + Math.floor(rnd() * 3)
		return schema.node('heading', { level }, inline(rnd))
	}
	if (r < 0.85) {
		const count = 1 + Math.floor(rnd() * 3)
		const paragraphs: PMNode[] = []
		for (let i = 0; i < count; i++) paragraphs.push(schema.node('paragraph', null, inline(rnd)))
		return schema.node('blockquote', null, paragraphs)
	}
	return schema.node('scene_break')
}

/** One document with every node type and mark. */
export function kitchenSink(): PMNode {
	const t = (text: string, ...names: string[]) =>
		schema.text(
			text,
			names.map((n) => schema.mark(n)),
		)
	const ai = schema.mark('provenance', { origin: 'ai', gen: GEN_1 })
	const edited = schema.mark('provenance', { origin: 'ai-edited', gen: GEN_2 })
	return schema.node('doc', null, [
		schema.node('heading', { level: 1 }, [t('Chapter one')]),
		schema.node('heading', { level: 2 }, [t('Part')]),
		schema.node('heading', { level: 3 }, [t('Small')]),
		schema.node('paragraph', null, [
			t('Plain, '),
			t('italic', 'em'),
			t(' bold', 'strong'),
			t(' under', 'underline'),
			t(' struck', 'strike'),
			schema.text(' machine', [ai]),
			schema.text(' edited 😀', [edited, schema.mark('em')]),
		]),
		schema.node('paragraph'),
		schema.node('scene_break'),
		schema.node('blockquote', null, [
			schema.node('paragraph', null, [t('Quoted')]),
			schema.node('paragraph', null, [t('twice', 'em', 'strong')]),
		]),
		schema.node('scene_break'),
	])
}

/** count random documents from a seed, the kitchen sink first. */
export function generatedDocs(count: number, seed = 1): PMNode[] {
	const rnd = random(seed)
	const docs = [kitchenSink()]
	while (docs.length < count) {
		const blocks: PMNode[] = []
		const length = 1 + Math.floor(rnd() * 8)
		for (let i = 0; i < length; i++) blocks.push(block(rnd))
		const doc = schema.node('doc', null, blocks)
		doc.check()
		docs.push(doc)
	}
	return docs
}
