// What the tree's commands do, apart from how they look: they are shared by the panel, its row
// menu and the keyboard shortcuts (`scene.new`, `scene.split`).
import { t } from '../../i18n'
import type { NodeId, NodeRow } from '../../model/types'
import { errorCode, type Project } from '../../project'
import { showToast } from '../../ui/Toast'
import { placementForNew, scenesUnder } from './plan'

/** Marks the moment before a choice in the tree calls Navigator.goTo (tests/perf/tree.perf.ts). */
export const TREE_GOTO_MARK = 'fjader:tree-goto'

export function reportError(error: unknown): void {
	const message = error instanceof Error ? error.message : String(error)
	showToast(t('tree.failed', { message }))
}

type Stores = Pick<Project, 'store' | 'navigator'>

/** Creates a scene or a folder next to `anchor` (see placementForNew). */
export function createNode(
	{ store }: Stores,
	kind: NodeRow['kind'],
	anchor: NodeId | null,
): Promise<NodeRow> {
	const { parentId, after } = placementForNew(store, anchor)
	return kind === 'scene' ? store.createScene(parentId, after) : store.createFolder(parentId, after)
}

/** `scene.new`: a scene after the one that holds the caret, with the caret in it. */
export async function newSceneAtCaret(project: Stores): Promise<void> {
	try {
		const node = await createNode(project, 'scene', project.navigator.current()?.sceneId ?? null)
		project.navigator.goTo({ sceneId: node.id, offset: 0 })
	} catch (error) {
		reportError(error)
	}
}

/** `scene.split` and "Split at caret": cuts the scene where the caret is; the caret moves to the
 * start of the new scene. */
export async function splitAtCaret(project: Stores): Promise<string | null> {
	const at = project.navigator.current()
	if (!at) return null
	try {
		const created = await project.store.splitScene(at)
		project.navigator.goTo({ sceneId: created, offset: 0 }, { focus: false })
		showToast(t('tree.split.done'))
		return created
	} catch (error) {
		reportError(error)
		return null
	}
}

/** "Merge with previous scene". A scene that changed during the merge is kept (the store rejects
 * with `io`); the writer is told that its text is in both. */
export async function mergeWithPrevious(project: Stores, sceneId: NodeId): Promise<void> {
	const { store, navigator } = project
	const previous = store.manuscript()[store.indexOf(sceneId) - 1]
	try {
		await store.mergeWithPrevious(sceneId)
		// The scene is in the Trash now: the caret goes to the scene that holds its text.
		if (previous && navigator.current()?.sceneId === sceneId) {
			navigator.goTo({ sceneId: previous, offset: 0 }, { focus: false })
		}
		showToast(t('tree.merged'))
	} catch (error) {
		if (errorCode(error) === 'io') showToast(t('tree.mergeChanged'), 12_000)
		else reportError(error)
	}
}

/** Moves a node to the Trash. When the caret was in it, the caret goes to the scene that takes
 * its place, so that the editor never rests on a scene that is gone. */
export async function trashNode(project: Stores, id: NodeId): Promise<void> {
	const { store, navigator } = project
	const gone = new Set(scenesUnder(store, id))
	const here = navigator.current()
	let next: string | undefined
	if (here && gone.has(here.sceneId)) {
		const order = store.manuscript()
		const before = order.slice(0, store.indexOf(here.sceneId)).filter((s) => !gone.has(s)).length
		const rest = order.filter((s) => !gone.has(s))
		next = rest[Math.min(before, rest.length - 1)]
	}
	try {
		await store.trash(id)
		if (next) navigator.goTo({ sceneId: next, offset: 0 }, { focus: false })
	} catch (error) {
		reportError(error)
	}
}
