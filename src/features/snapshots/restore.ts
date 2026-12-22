// Restoring a snapshot (architecture.md section 4.6): the snapshot's content is written into the
// scene's current document as one new change, so it can be undone and a mounted editor is not
// rebuilt. The scene as it was is kept first, as a "Before restore" snapshot.
import type { Node as PMNode } from 'prosemirror-model'
import { Transform } from 'prosemirror-transform'
import { docFromYdoc, ydocFromStored } from '../../model/convert'
import type { SceneId, SnapshotId } from '../../model/types'
import type { Project } from '../../project'

/** The document a snapshot holds. Throws SceneDocError when this build cannot read it. */
export function snapshotDoc(project: Project, state: Uint8Array): PMNode {
	const ydoc = ydocFromStored(state, [])
	try {
		return docFromYdoc(ydoc, project.profile)
	} finally {
		ydoc.destroy()
	}
}

/** Replaces the text of the snapshot's scene with the snapshot's. Resolves with the scene. */
export async function restoreSnapshot(project: Project, id: SnapshotId): Promise<SceneId> {
	const { storage, scenes } = project
	const { meta, state } = await storage.getSnapshot(id)
	// Read the snapshot before anything is written: one this build cannot read must not leave a
	// "Before restore" snapshot behind for nothing.
	const restored = snapshotDoc(project, state)
	await storage.createSnapshot(meta.sceneId, 'pre-restore')
	const scene = await scenes.acquire(meta.sceneId)
	try {
		// The restore is a step of its own, not part of the typing before it.
		scene.undo.stopCapturing()
		await scenes.apply(meta.sceneId, 'edit', (doc) =>
			new Transform(doc).replaceWith(0, doc.content.size, restored.content),
		)
		scene.undo.stopCapturing()
	} finally {
		scenes.release(meta.sceneId)
	}
	return meta.sceneId
}
