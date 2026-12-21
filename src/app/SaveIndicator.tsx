// The save state in the top bar ("Saved", "Saving…", or an error), and the notice that cannot be
// dismissed when changes are not being saved (architecture.md section 12).
import { useEffect, useState, useSyncExternalStore } from 'react'
import { t } from '../i18n'
import { saveFile } from '../platform/save-file'
import { useProject } from '../project'
import type { SaveProblem } from '../project/types'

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

/** The notice for a write failure that survived the restart (`stopped`) or a scene whose updates
 * were rejected (`invalid`), with a download of the text held in memory. */
export function NotSavingNotice() {
	const { store, scenes } = useProject()
	const { problem } = useSaveState()
	if (!problem || problem.kind === 'retrying') return null
	const sceneTitle = (id: string) => store.node(id)?.title || t('notSaving.untitledScene')
	const download = () => {
		const order = (id: string) => {
			const i = store.indexOf(id)
			return i < 0 ? Number.MAX_SAFE_INTEGER : i
		}
		const texts = scenes.loadedTexts().sort((a, b) => order(a.sceneId) - order(b.sceneId))
		const body = texts.map((s) => `${sceneTitle(s.sceneId)}\n\n${s.text}`).join('\n\n\n')
		const name = `${store.meta().title || 'Fjäder'}.txt`
		void saveFile(name, new TextEncoder().encode(body), 'text/plain')
	}
	return (
		<div className="fj-notsaving" role="alert">
			<p className="fj-notsaving__title">{t('notSaving.title')}</p>
			<p className="fj-notsaving__body">
				{problem.kind === 'invalid'
					? t('notSaving.invalid', { scenes: problem.sceneIds.map(sceneTitle).join(', ') })
					: t('notSaving.stopped')}
			</p>
			<button type="button" className="fj-button fj-button--primary" onClick={download}>
				{t('notSaving.download')}
			</button>
		</div>
	)
}
