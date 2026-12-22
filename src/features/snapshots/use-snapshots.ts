// The snapshots of the scene holding the caret.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { SceneId } from '../../model/types'
import { useProject } from '../../project'
import type { SnapshotMeta } from '../../storage/protocol'

/** The scene the Navigator is in, following the caret from scene to scene. */
export function useCurrentScene(): SceneId | null {
	const { navigator, store } = useProject()
	const id = useSyncExternalStore(
		navigator.subscribe,
		() => navigator.current()?.sceneId ?? null,
		() => null,
	)
	return id !== null && store.node(id)?.kind === 'scene' ? id : null
}

export type SnapshotList =
	| { status: 'loading' }
	| { status: 'ready'; snapshots: SnapshotMeta[] }
	| { status: 'failed'; message: string }

/** The list for a scene, and a function that loads it again. The first change the scene
 * stores after the list was loaded may have taken an automatic snapshot: the list loads once more
 * then. */
export function useSnapshots(sceneId: SceneId | null): [SnapshotList, () => Promise<void>] {
	const { storage } = useProject()
	const [list, setList] = useState<SnapshotList>({ status: 'loading' })
	const current = useRef(sceneId)
	current.current = sceneId

	const reload = useCallback(async () => {
		if (sceneId === null) return
		try {
			const snapshots = await storage.listSnapshots(sceneId)
			if (current.current === sceneId) setList({ status: 'ready', snapshots })
		} catch (error) {
			if (current.current === sceneId) {
				setList({
					status: 'failed',
					message: error instanceof Error ? error.message : String(error),
				})
			}
		}
	}, [storage, sceneId])

	useEffect(() => {
		if (sceneId === null) return
		setList({ status: 'loading' })
		let armed = true
		reload()
		const stop = storage.on((event) => {
			if (armed && event.type === 'durable' && event.sceneId === sceneId) {
				armed = false
				void reload()
			}
		})
		return () => {
			armed = false
			stop()
		}
	}, [storage, sceneId, reload])

	return [list, reload]
}
