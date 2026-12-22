// One scene's EditorView, bound to its Y.Doc (docs/specs/05-editor-windowing.md, "scene/").
//
// The binding's own undo plugin is not installed: undo keys go to the UndoCoordinator. The scene
// is checked with docFromYdoc before it is bound, because y-prosemirror deletes, inside the bound
// Y.Doc, any content it cannot build, and that deletion would be saved. A scene that fails the
// check is not bound; the pane shows it as unreadable and its stored bytes stay as they are.
import { baseKeymap } from 'prosemirror-commands'
import { keymap } from 'prosemirror-keymap'
import { EditorState, type Transaction } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { initProseMirrorDoc, updateYFragment, ySyncPlugin } from 'y-prosemirror'
import { docFromYdoc } from '../../model/convert'
import type { FormatProfile } from '../../model/profile'
import { provenancePlugin } from '../../model/provenance'
import type { SceneId } from '../../model/types'
import type { SceneDoc, SceneStore } from '../../project/types'
import { clipboardParser } from '../clipboard/content'
import { crossPlugin } from '../selection/cross'
import { type OutsideRanges, outsideKey, outsidePlugin, placeholderPlugin } from './decorations'

export interface SceneHooks {
	lang: string
	/** The editor's accessible name. */
	label: string
	placeholder: string
	/** This scene's highlights from outside, by source. */
	outside(): Iterable<OutsideRanges>
	/** Called after every transaction the view applies. */
	onTransaction(scene: SceneView, tr: Transaction): void
	/** Pane-level keys (undo, redo, formatting); returns true when handled. */
	onKey(scene: SceneView, event: KeyboardEvent): boolean
	/** The browser's own undo and redo input (the Edit menu, shake to undo). */
	onHistory(redo: boolean): void
}

export interface SceneView {
	sceneId: SceneId
	view: EditorView
	/** Re-reads the outside highlights. */
	refreshOutside(): void
	destroy(): void
}

/** Creates the editor inside slot, which must be empty. Throws SceneDocError when the scene
 * cannot be shown; nothing is changed then. */
export function createSceneView(
	slot: HTMLElement,
	scene: SceneDoc,
	profile: FormatProfile,
	store: SceneStore,
	hooks: SceneHooks,
): SceneView {
	const checked = docFromYdoc(scene.ydoc, profile)
	// The check read a copy; building again from the bound fragment gives the binding its mapping
	// in the same task, so it does not render the document a second time.
	const { doc, mapping } =
		scene.body.length === 0
			? { doc: checked, mapping: new Map() }
			: initProseMirrorDoc(scene.body, profile.schema)

	const emptyContent = profile.schema.topNodeType.createAndFill()?.content
	let self: SceneView | null = null
	const view: EditorView = new EditorView(slot, {
		state: EditorState.create({
			doc,
			plugins: [
				ySyncPlugin(scene.body, { mapping }),
				provenancePlugin(),
				outsidePlugin(() => hooks.outside()),
				crossPlugin(),
				placeholderPlugin(hooks.placeholder),
				keymap(profile.keymap),
				keymap(baseKeymap),
			],
		}),
		attributes: {
			class: 'scene-text',
			'data-fjader': '',
			spellcheck: 'true',
			lang: hooks.lang,
			role: 'textbox',
			'aria-multiline': 'true',
			'aria-label': hooks.label,
		},
		// The app's own HTML keeps its spaces (clipboard/content.ts).
		clipboardParser: clipboardParser(profile.schema),
		dispatchTransaction(tr) {
			view.updateState(view.state.apply(tr))
			if (self) hooks.onTransaction(self, tr)
		},
		handleKeyDown: (_view, event) => (self ? hooks.onKey(self, event) : false),
		handleDOMEvents: {
			beforeinput(_view, event) {
				const type = (event as InputEvent).inputType
				if (type !== 'historyUndo' && type !== 'historyRedo') return false
				event.preventDefault()
				hooks.onHistory(type === 'historyRedo')
				return true
			},
		},
	})

	const unregister = store.mount(scene.sceneId, {
		apply(edit) {
			const changed = edit(view.state.doc)
			if (!changed.docChanged) return
			if (emptyContent && changed.doc.content.eq(emptyContent)) {
				// The binding does not store a change that leaves the document empty when it is the
				// editor's first (it takes it for the editor's initial content), so the scene would
				// look empty while its Y.Doc, and storage, kept the text. Written to the Y.Doc
				// directly instead, as for a scene that is not mounted; the editor follows.
				scene.ydoc.transact(() => {
					updateYFragment(scene.ydoc, scene.body, changed.doc, {
						mapping: new Map(),
						isOMark: new Map(),
					})
				}, 'edit')
				return
			}
			const tr = view.state.tr
			for (const step of changed.steps) tr.step(step)
			view.dispatch(tr)
		},
	})

	self = {
		sceneId: scene.sceneId,
		view,
		refreshOutside() {
			view.dispatch(view.state.tr.setMeta(outsideKey, true))
		},
		destroy() {
			unregister()
			view.destroy()
		},
	}
	return self
}
