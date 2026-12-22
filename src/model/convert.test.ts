import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import {
	BODY,
	docFromThrowawayYdoc,
	docFromYdoc,
	emptySceneState,
	SceneDocError,
	stateFromDoc,
	ydocFromStored,
} from './convert'
import { prose } from './prose'
import { GEN_1, generatedDocs, kitchenSink } from './test-docs'

describe('convert', () => {
	test('docFromYdoc(ydocFromStored(stateFromDoc(doc), [])) equals doc, marks included', () => {
		for (const doc of generatedDocs(200, 11)) {
			const back = docFromYdoc(ydocFromStored(stateFromDoc(doc), []), prose)
			expect(back.toJSON()).toEqual(doc.toJSON())
			expect(back.eq(doc)).toBe(true)
			expect(docFromThrowawayYdoc(ydocFromStored(stateFromDoc(doc), []), prose).eq(doc)).toBe(true)
		}
	})

	test('the Y.Doc has one XmlFragment named body in the binding layout', () => {
		const ydoc = ydocFromStored(stateFromDoc(kitchenSink()), [])
		expect([...ydoc.share.keys()]).toEqual([BODY])
		const body = ydoc.getXmlFragment(BODY)
		const first = body.get(0) as Y.XmlElement
		expect(first.nodeName).toBe('heading')
		expect(first.getAttribute('level')).toBe(1 as unknown as string)
		const paragraph = body.get(3) as Y.XmlElement
		const text = paragraph.get(0) as Y.XmlText
		const delta = text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]
		expect(delta[1]).toEqual({ insert: 'italic', attributes: { em: {} } })
		expect(delta.find((d) => d.insert === ' machine')?.attributes).toEqual({
			provenance: { origin: 'ai', gen: GEN_1 },
		})
	})

	test('updates logged after the state are applied, with origin load', () => {
		const state = emptySceneState(prose)
		const ydoc = ydocFromStored(state, [])
		const updates: Uint8Array[] = []
		ydoc.on('update', (u: Uint8Array) => updates.push(u))
		const text = new Y.XmlText()
		;(ydoc.getXmlFragment(BODY).get(0) as Y.XmlElement).insert(0, [text])
		text.insert(0, 'Hello')
		text.insert(5, ' world')
		// Record the origin of every transaction while loading.
		const origins: unknown[] = []
		const emit = Y.Doc.prototype.emit
		Y.Doc.prototype.emit = function (this: Y.Doc, name: string, args: unknown[]) {
			if (name === 'afterTransaction') origins.push((args[0] as Y.Transaction).origin)
			return emit.call(this, name as never, args as never)
		} as typeof emit
		let loaded: Y.Doc
		try {
			loaded = ydocFromStored(state, updates)
		} finally {
			Y.Doc.prototype.emit = emit
		}
		expect(docFromYdoc(loaded, prose).textContent).toBe('Hello world')
		expect(origins.length).toBe(1 + updates.length)
		expect(origins.every((o) => o === 'load')).toBe(true)
	})

	test('ydocFromStored without a state starts from the updates alone', () => {
		const update = emptySceneState(prose)
		expect(docFromYdoc(ydocFromStored(null, [update]), prose).toJSON()).toEqual({
			type: 'doc',
			content: [{ type: 'paragraph' }],
		})
	})

	test('emptySceneState holds one empty paragraph; an empty Y.Doc reads the same', () => {
		const doc = docFromYdoc(ydocFromStored(emptySceneState(prose), []), prose)
		expect(doc.toJSON()).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
		expect(docFromYdoc(new Y.Doc(), prose).eq(doc)).toBe(true)
	})

	describe('content that does not fit the schema', () => {
		/** A Y.Doc whose body holds the given elements, built the way the binding stores them. */
		function ydocWith(...elements: Y.XmlElement[]): Y.Doc {
			const ydoc = new Y.Doc()
			ydoc.getXmlFragment(BODY).insert(0, elements)
			return ydoc
		}
		function element(
			name: string,
			attrs: Record<string, unknown>,
			...children: (Y.XmlElement | Y.XmlText)[]
		) {
			const el = new Y.XmlElement(name)
			for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value as string)
			el.insert(0, children)
			return el
		}
		function text(value: string, attributes?: Record<string, unknown>) {
			const t = new Y.XmlText()
			t.insert(0, value, attributes)
			return t
		}
		function expectError(ydoc: Y.Doc, code: SceneDocError['code']) {
			// The in-place reading finds the same fault, in its own copy here.
			const throwaway = new Y.Doc()
			Y.applyUpdate(throwaway, Y.encodeStateAsUpdate(ydoc))
			expect(() => docFromThrowawayYdoc(throwaway, prose)).toThrow(SceneDocError)
			const before = Y.encodeStateAsUpdate(ydoc)
			let error: unknown
			try {
				docFromYdoc(ydoc, prose)
			} catch (e) {
				error = e
			}
			expect(error).toBeInstanceOf(SceneDocError)
			expect((error as SceneDocError).code).toBe(code)
			// The caller's document is never changed.
			expect(Y.encodeStateAsUpdate(ydoc)).toEqual(before)
		}

		test('a block quote containing a heading is corrupt', () => {
			expectError(
				ydocWith(element('blockquote', {}, element('heading', { level: 1 }, text('h')))),
				'corrupt',
			)
		})

		test('a heading of level 7 is corrupt', () => {
			expectError(
				ydocWith(element('paragraph', {}, text('a')), element('heading', { level: 7 }, text('h'))),
				'corrupt',
			)
		})

		test('an invalid provenance gen is corrupt', () => {
			expectError(
				ydocWith(element('paragraph', {}, text('a', { provenance: { origin: 'ai', gen: 'x' } }))),
				'corrupt',
			)
		})

		test('an unknown element or mark is newer-schema', () => {
			expectError(
				ydocWith(element('paragraph', {}, text('a')), element('table', {})),
				'newer-schema',
			)
			expectError(ydocWith(element('paragraph', {}, text('a', { highlight: {} }))), 'newer-schema')
		})

		test('an unknown attribute of a node or mark is newer-schema', () => {
			// Binding would drop it from the stored scene at the first edit of the block.
			expectError(ydocWith(element('paragraph', { align: 'center' }, text('a'))), 'newer-schema')
			expectError(
				ydocWith(
					element(
						'paragraph',
						{},
						text('a', {
							provenance: { origin: 'ai', gen: '00000000-0000-4000-8000-000000000000', model: 'm' },
						}),
					),
				),
				'newer-schema',
			)
		})

		test('valid content leaves the Y.Doc unchanged too', () => {
			const ydoc = ydocFromStored(stateFromDoc(kitchenSink()), [])
			const before = Y.encodeStateAsUpdate(ydoc)
			docFromYdoc(ydoc, prose)
			expect(Y.encodeStateAsUpdate(ydoc)).toEqual(before)
		})
	})
})
