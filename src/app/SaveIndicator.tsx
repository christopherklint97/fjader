// The save state in the top bar ("Saved", "Saving…", or an error), and the notice that cannot be
// dismissed when changes are not being saved (architecture.md section 12).
import { useEffect, useState, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { saveFile } from '../platform/save-file'
import { useProject } from '../project'
import type { Project, SaveProblem } from '../project/types'

/** "Saving…" shows only when a save takes longer than this, so that the indicator (a live
 * region) does not flicker and announce every save. */
export const SAVING_SHOWN_AFTER_MS = 1000

type Shown = 'saved' | 'saving' | 'retrying' | 'failed'

function useSaveState(): { state: 'saved' | 'saving' | 'error'; problem: SaveProblem | null } {
	const { scenes } = useProject()
	const state = useSyncExternalStore(scenes.subscribe, scenes.saveState, scenes.saveState)
	const problem = useSyncExternalStore(scenes.subscribe, scenes.saveProblem, scenes.saveProblem)
	return { state, problem }
}

export function SaveIndicator() {
	const { state, problem } = useSaveState()
	const [slow, setSlow] = useState(false)
	useEffect(() => {
		if (state !== 'saving') {
			setSlow(false)
			return
		}
		const timer = setTimeout(() => setSlow(true), SAVING_SHOWN_AFTER_MS)
		return () => clearTimeout(timer)
	}, [state])
	let shown: Shown = 'saved'
	if (state === 'error') shown = problem?.kind === 'retrying' ? 'retrying' : 'failed'
	else if (state === 'saving' && slow) shown = 'saving'
	const label = {
		saved: t('save.saved'),
		saving: t('save.saving'),
		retrying: t('save.retrying'),
		failed: t('save.failed'),
	}[shown]
	return (
		<div className={`fj-save fj-save--${shown}`} role="status" aria-live="polite">
			{label}
		</div>
	)
}

/** Saves the text of every scene in memory, in manuscript order, as a plain text file. */
export function downloadText(project: Project): void {
	const { store, scenes } = project
	const order = (id: string) => {
		const i = store.indexOf(id)
		return i < 0 ? Number.MAX_SAFE_INTEGER : i
	}
	const sceneTitle = (id: string) => store.node(id)?.title || t('notSaving.untitledScene')
	const texts = scenes.loadedTexts().sort((a, b) => order(a.sceneId) - order(b.sceneId))
	const body = texts.map((s) => `${sceneTitle(s.sceneId)}\n\n${s.text}`).join('\n\n\n')
	const name = `${store.meta().title || 'Fjäder'}.txt`
	void saveFile(name, new TextEncoder().encode(body), 'text/plain')
}

function problemText(project: Project, problem: SaveProblem): string {
	const sceneTitle = (id: string) => project.store.node(id)?.title || t('notSaving.untitledScene')
	switch (problem.kind) {
		case 'invalid':
			return t('notSaving.invalid', { scenes: problem.sceneIds.map(sceneTitle).join(', ') })
		case 'storage':
			return problem.code === 'quota' ? t('notSaving.quota') : t('notSaving.corrupt')
		default:
			return t('notSaving.stopped')
	}
}

/** The notice for a write failure that survived the restart (`stopped`), a scene whose updates
 * were rejected (`invalid`), or a lasting storage failure (`corrupt`, `quota`), with a download
 * of the text held in memory (architecture.md section 12). */
export function NotSavingNotice() {
	const project = useProject()
	const { problem } = useSaveState()
	if (!problem || problem.kind === 'retrying') return null
	return (
		<div className="fj-notsaving" role="alert" data-problem={problem.kind}>
			<p className="fj-notsaving__title">{t('notSaving.title')}</p>
			<p className="fj-notsaving__body">{problemText(project, problem)}</p>
			<button
				type="button"
				className="fj-button fj-button--primary"
				onClick={() => downloadText(project)}
			>
				{t('notSaving.download')}
			</button>
		</div>
	)
}
