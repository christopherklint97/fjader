// Simulated typing into a scene's Y.Doc, for unit, browser and performance tests. Every change
// yields the Yjs update an editor would send, numbered from the scene's stored sequence.
import * as Y from 'yjs'
import { BODY, docFromYdoc, ydocFromStored } from '../../../model/convert'
import { prose } from '../../../model/prose'
import { random } from '../../../model/test-docs'
import { plainText } from '../../../model/text'
import type { SceneId } from '../../../model/types'
import type { StoredDoc } from '../../protocol'

const WORDS = 'the a river stone light quiet morning letter window garden voice winter road'.split(
	' ',
)

export class Typist {
	readonly ydoc: Y.Doc
	seq: number
	private updates: Uint8Array[] = []
	private rnd: () => number

	constructor(
		readonly sceneId: SceneId,
		stored: Pick<StoredDoc, 'state' | 'updates' | 'lastSeq'> | null = null,
		seed = 1,
	) {
		this.ydoc = ydocFromStored(stored?.state ?? null, stored?.updates ?? [])
		this.seq = stored?.lastSeq ?? 0
		this.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
			if (origin !== 'load') this.updates.push(update)
		})
		this.rnd = random(seed)
	}

	/** The paragraph's text node that typing goes into, made if needed. */
	private lastText(): Y.XmlText {
		const body = this.ydoc.getXmlFragment(BODY)
		let para = body.length > 0 ? body.get(body.length - 1) : null
		if (!(para instanceof Y.XmlElement)) {
			para = new Y.XmlElement('paragraph')
			body.push([para])
		}
		const last = para.length > 0 ? para.get(para.length - 1) : null
		if (last instanceof Y.XmlText) return last
		const text = new Y.XmlText()
		para.push([text])
		return text
	}

	private take(): { seq: number; bytes: Uint8Array } {
		const bytes =
			this.updates.length === 1 ? (this.updates[0] as Uint8Array) : Y.mergeUpdates(this.updates)
		this.updates = []
		this.seq++
		return { seq: this.seq, bytes }
	}

	/** Types text at the end of the last paragraph as one change. */
	type(text: string): { seq: number; bytes: Uint8Array } {
		const node = this.lastText()
		node.insert(node.length, text)
		return this.take()
	}

	/** Starts a new paragraph as one change. */
	paragraph(): { seq: number; bytes: Uint8Array } {
		const para = new Y.XmlElement('paragraph')
		this.ydoc.transact(() => {
			this.ydoc.getXmlFragment(BODY).push([para])
			para.push([new Y.XmlText()])
		})
		return this.take()
	}

	/** One random change: mostly a word, sometimes a new paragraph. */
	next(): { seq: number; bytes: Uint8Array } {
		const r = this.rnd()
		if (r < 0.03) return this.paragraph()
		const word = WORDS[Math.floor(this.rnd() * WORDS.length)] as string
		return this.type(r < 0.1 ? `${word}. ` : `${word} `)
	}

	text(): string {
		return plainText(docFromYdoc(this.ydoc, prose))
	}
}

/** The plain text of a stored document. */
export function storedText(doc: Pick<StoredDoc, 'state' | 'updates'>): string {
	const ydoc = ydocFromStored(doc.state, doc.updates)
	const text = plainText(docFromYdoc(ydoc, prose))
	ydoc.destroy()
	return text
}
