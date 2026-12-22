// The scenes the writer has been in, newest first: what quick open lists before anything is typed.
// Fed by the Navigator's subscribe, which fires when the position moves to another scene.
import type { SceneId } from '../../model/types'
import type { Navigator } from '../../project/types'

export const RECENT_LIMIT = 50

export interface Recent {
	visit(sceneId: SceneId): void
	/** Newest first. */
	list(): SceneId[]
}

export function createRecent(limit = RECENT_LIMIT): Recent {
	let ids: SceneId[] = []
	return {
		visit(sceneId) {
			if (ids[0] === sceneId) return
			ids = [sceneId, ...ids.filter((id) => id !== sceneId)].slice(0, limit)
		},
		list: () => ids,
	}
}

const trackers = new WeakMap<Navigator, Recent>()

/** The project's recent scenes. The first call starts following the navigator (with the scene it
 * is in now), so call it when the project screen opens. */
export function recentScenes(navigator: Navigator): Recent {
	let recent = trackers.get(navigator)
	if (!recent) {
		const tracker = createRecent()
		recent = tracker
		trackers.set(navigator, tracker)
		const note = () => {
			const at = navigator.current()
			if (at) tracker.visit(at.sceneId)
		}
		note()
		// Never unsubscribed: the navigator drops its listeners when the project closes.
		navigator.subscribe(note)
	}
	return recent
}
