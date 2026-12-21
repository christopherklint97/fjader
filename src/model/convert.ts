// The only code that converts between Yjs bytes and ProseMirror documents (architecture.md
// section 4.5). A scene's Y.Doc has one shared type, the Y.XmlFragment `body`, in the layout the
// y-prosemirror binding writes.
import type { Node as PMNode } from 'prosemirror-model'
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror'
import * as Y from 'yjs'
import type { FormatProfile } from './profile'

export const BODY = 'body' // name of the Y.XmlFragment

/** A Y.Doc from a stored state and the updates logged after it, applied with origin 'load'. */
export function ydocFromStored(state: Uint8Array | null, updates: Uint8Array[]): Y.Doc {
	const ydoc = new Y.Doc()
	if (state) Y.applyUpdate(ydoc, state, 'load')
	for (const update of updates) Y.applyUpdate(ydoc, update, 'load')
	return ydoc
}

/** The ProseMirror document of a scene's Y.Doc. An empty body gives the profile's empty
 * document (one empty paragraph), since a scene is never empty. */
export function docFromYdoc(ydoc: Y.Doc, profile: FormatProfile): PMNode {
	const fragment = ydoc.getXmlFragment(BODY)
	if (fragment.length === 0) return emptyDoc(profile)
	return yXmlFragmentToProseMirrorRootNode(fragment, profile.schema)
}

/** The full state of a new Y.Doc holding doc. */
export function stateFromDoc(doc: PMNode): Uint8Array {
	const ydoc = new Y.Doc()
	prosemirrorToYXmlFragment(doc, ydoc.getXmlFragment(BODY))
	const state = Y.encodeStateAsUpdate(ydoc)
	ydoc.destroy()
	return state
}

/** The state of a scene holding one empty paragraph. */
export function emptySceneState(profile: FormatProfile): Uint8Array {
	return stateFromDoc(emptyDoc(profile))
}

function emptyDoc(profile: FormatProfile): PMNode {
	const doc = profile.schema.topNodeType.createAndFill()
	if (!doc) throw new Error(`profile ${profile.id} has no empty document`)
	return doc
}
