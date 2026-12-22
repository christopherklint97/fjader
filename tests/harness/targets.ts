// The word-targets indicator (docs/specs/12-word-targets.md) in the editor harness page, so that
// tests/perf/editor.perf.ts measures typing with it mounted, and the count of a selection over the
// whole fixture.
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { EditorPane } from '../../src/editor'
import { selectionWords } from '../../src/features/targets/selection'
import { TargetsView } from '../../src/features/targets/TargetsIndicator'
import type { Project } from '../../src/project/types'

/** Sets the targets and renders the indicator in a corner of the page. Returns the function that
 * removes it. */
export async function mountTargets(
	project: Project,
	pane: EditorPane,
	targets: { targetWords: number | null; targetDaily: number | null },
): Promise<() => void> {
	await project.store.setMeta(targets)
	const box = document.createElement('div')
	box.id = 'targets'
	box.style.cssText = 'position: fixed; top: 0; right: 0; z-index: 1; background: Canvas'
	document.body.append(box)
	const root = createRoot(box)
	root.render(createElement(TargetsView, { project, pane }))
	await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
	return () => {
		root.unmount()
		box.remove()
	}
}

/** Counts the words of a selection from the first character of the manuscript to the last, with
 * both end scenes in memory, as they are in an editor. */
export async function timeWholeSelection(
	project: Project,
): Promise<{ ms: number; words: number; total: number }> {
	const order = project.store.manuscript()
	const first = order[0] as string
	const last = order[order.length - 1] as string
	await Promise.all([project.scenes.acquire(first), project.scenes.acquire(last)])
	try {
		const sel = {
			anchor: { sceneId: first, offset: 0 },
			head: { sceneId: last, offset: project.store.stats(last).chars },
		}
		const start = performance.now()
		const words = selectionWords(sel, project)
		const ms = performance.now() - start
		return { ms, words: words ?? -1, total: project.store.totalWords() }
	} finally {
		project.scenes.release(first)
		project.scenes.release(last)
	}
}
