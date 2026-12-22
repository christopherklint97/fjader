// Helpers for the stores' unit tests (not imported by app code).
import type { Node as PMNode } from 'prosemirror-model'
import { Transform } from 'prosemirror-transform'
import { docFromYdoc } from '../model/convert'
import { prose } from '../model/prose'
import { plainText } from '../model/text'
import type { SceneId } from '../model/types'
import { type MemoryClientOptions, openMemoryProject } from '../storage/testing/memory-client'
import { createProject } from './project'
import type { Project } from './types'

const schema = prose.schema

/** A document of paragraphs, one per string. */
export function paragraphs(...texts: string[]): PMNode {
	return schema.node(
		'doc',
		null,
		texts.map((text) => schema.node('paragraph', null, text ? [schema.text(text)] : [])),
	)
}

/** A memory client with a project open, and the stores over it. */
export async function memoryProject(
	options: MemoryClientOptions & { title?: string; lang?: string } = {},
) {
	const { client, meta } = await openMemoryProject(options)
	const project = await createProject(client, meta)
	const first = project.store.manuscript()[0] as SceneId
	return { client, project, first }
}

/** The plain text of a scene as the SceneStore holds it. */
export async function textOf(project: Project, sceneId: SceneId): Promise<string> {
	const scene = await project.scenes.acquire(sceneId)
	try {
		return plainText(docFromYdoc(scene.ydoc, project.profile))
	} finally {
		project.scenes.release(sceneId)
	}
}

/** Types text at the end of a scene, as an `edit` (an undoable change). */
export function typeAtEnd(project: Project, sceneId: SceneId, text: string): Promise<void> {
	return project.scenes.apply(sceneId, 'edit', (doc) => {
		const end = doc.content.size - 1
		return new Transform(doc).insert(end, schema.text(text))
	})
}

/** Replaces a scene's whole text with paragraphs, as an `edit`. */
export function setText(project: Project, sceneId: SceneId, ...texts: string[]): Promise<void> {
	return project.scenes.apply(sceneId, 'edit', (doc) =>
		new Transform(doc).replaceWith(0, doc.content.size, paragraphs(...texts).content),
	)
}

/** Waits for timers and microtasks (the memory client commits on a macrotask). */
export function tick(ms = 0): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}
