// The only code that converts between Yjs bytes and ProseMirror documents (architecture.md
// section 4.5). A scene's Y.Doc has one shared type, the Y.XmlFragment `body`, in the layout the
// y-prosemirror binding writes.
import type { Node as PMNode, Schema } from 'prosemirror-model'
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror'
import * as Y from 'yjs'
import type { FormatProfile } from './profile'

export const BODY = 'body' // name of the Y.XmlFragment

/** A stored scene document that the profile cannot read. `newer-schema`: it names a node type or
 * mark the profile does not know, so a newer build probably wrote it. `corrupt`: anything else
 * that breaks the schema. The codes match StorageErrorCode. */
export class SceneDocError extends Error {
	readonly code: 'corrupt' | 'newer-schema'
	constructor(code: 'corrupt' | 'newer-schema', message: string) {
		super(message)
		this.name = 'SceneDocError'
		this.code = code
	}
}

/** A Y.Doc from a stored state and the updates logged after it, applied with origin 'load'. */
export function ydocFromStored(state: Uint8Array | null, updates: Uint8Array[]): Y.Doc {
	const ydoc = new Y.Doc()
	if (state) Y.applyUpdate(ydoc, state, 'load')
	for (const update of updates) Y.applyUpdate(ydoc, update, 'load')
	return ydoc
}

/** The ProseMirror document of a scene's Y.Doc. An empty body gives the profile's empty
 * document (one empty paragraph), since a scene is never empty. Never changes ydoc. Throws
 * SceneDocError when the content does not fit the profile's schema. */
export function docFromYdoc(ydoc: Y.Doc, profile: FormatProfile): PMNode {
	const fragment = ydoc.getXmlFragment(BODY)
	if (fragment.length === 0) return emptyDoc(profile)
	checkNames(fragment, profile.schema)
	// y-prosemirror deletes, inside the Y.Doc it reads, every element it cannot turn into a node:
	// read a throwaway copy so that ydoc never changes.
	const copy = new Y.Doc()
	Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc))
	try {
		return convertInPlace(copy, profile)
	} finally {
		copy.destroy()
	}
}

/** docFromYdoc for a Y.Doc that is read once and destroyed (one built from storage for a single
 * task): read in place, without docFromYdoc's copy, which is most of its time. ydoc may be
 * changed, so it must not be used for anything else afterwards. */
export function docFromThrowawayYdoc(ydoc: Y.Doc, profile: FormatProfile): PMNode {
	const fragment = ydoc.getXmlFragment(BODY)
	if (fragment.length === 0) return emptyDoc(profile)
	checkNames(fragment, profile.schema)
	return convertInPlace(ydoc, profile)
}

/** Converts ydoc's body; any element y-prosemirror deletes because it cannot build it means the
 * content is bad. */
function convertInPlace(ydoc: Y.Doc, profile: FormatProfile): PMNode {
	let dropped = false
	const onUpdate = () => {
		dropped = true
	}
	ydoc.on('update', onUpdate)
	const doc = yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment(BODY), profile.schema)
	ydoc.off('update', onUpdate)
	if (dropped) throw new SceneDocError('corrupt', 'scene has content the schema rejects')
	try {
		doc.check()
	} catch (error) {
		throw new SceneDocError('corrupt', `scene does not fit the schema: ${String(error)}`)
	}
	return doc
}

/** Throws newer-schema when the fragment names a node type, mark or attribute the schema does
 * not have. Converting would drop it, and the first edit of the block would then delete it from
 * the stored scene. */
function checkNames(type: Y.XmlFragment | Y.XmlElement, schema: Schema): void {
	for (const child of type.toArray()) {
		if (child instanceof Y.XmlElement) {
			const nodeType = schema.nodes[child.nodeName]
			if (!nodeType) throw new SceneDocError('newer-schema', `unknown node type ${child.nodeName}`)
			checkAttrs(Object.keys(child.getAttributes()), nodeType.spec.attrs, child.nodeName)
			checkNames(child, schema)
		} else if (child instanceof Y.XmlText) {
			for (const op of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
				for (const [key, value] of Object.entries(op.attributes ?? {})) {
					// y-prosemirror names overlapping marks `<name>--<hash>`.
					const name = key.split('--')[0] as string
					const markType = schema.marks[name]
					if (!markType) throw new SceneDocError('newer-schema', `unknown mark ${name}`)
					if (value !== null && typeof value === 'object') {
						checkAttrs(Object.keys(value), markType.spec.attrs, name)
					}
				}
			}
		}
	}
}

function checkAttrs(keys: string[], known: object | undefined, owner: string): void {
	for (const key of keys) {
		if (!known || !Object.hasOwn(known, key)) {
			throw new SceneDocError('newer-schema', `unknown attribute ${key} of ${owner}`)
		}
	}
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
