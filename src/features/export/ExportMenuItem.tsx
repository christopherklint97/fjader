// "Export manuscript" in the project menu and its dialog (docs/specs/14-docx-export.md).
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../i18n'
import type { ManuscriptInfo } from '../../model/types'
import { isTouch } from '../../platform/env'
import { saveFile } from '../../platform/save-file'
import { useProject } from '../../project'
import { Dialog } from '../../ui/Dialog'
import { MenuItem } from '../../ui/Menu'
import { showToast } from '../../ui/toasts'
import './export.css'
import { type ExportPhase, exportDocx, exportFileName } from './run-export'

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export function ExportMenuItem() {
	const [open, setOpen] = useState(false)
	return (
		<>
			<MenuItem onSelect={() => setOpen(true)}>{t('export.menu')}</MenuItem>
			{open ? createPortal(<ExportDialog onClose={() => setOpen(false)} />, document.body) : null}
		</>
	)
}

/** True where the file goes through the share sheet, which needs a fresh tap. */
function needsGesture(): boolean {
	return isTouch() && typeof navigator.canShare === 'function'
}

function ExportDialog({ onClose }: { onClose: () => void }) {
	const project = useProject()
	const [info, setInfo] = useState<ManuscriptInfo>(() => ({ ...project.store.meta().manuscript }))
	const [phase, setPhase] = useState<ExportPhase | null>(null)
	const [ready, setReady] = useState<Uint8Array | null>(null)
	const abort = useRef<AbortController | null>(null)
	const cancelButton = useRef<HTMLButtonElement>(null)
	const exportButton = useRef<HTMLButtonElement>(null)
	const busy = phase !== null && ready === null

	// Closing the dialog by any route, including the project screen going away, stops the export.
	useEffect(() => () => abort.current?.abort(new DOMException('cancelled', 'AbortError')), [])

	function cancel() {
		abort.current?.abort(new DOMException('cancelled', 'AbortError'))
	}

	function close() {
		cancel()
		onClose()
	}

	async function run(event: FormEvent) {
		event.preventDefault()
		if (busy || abort.current) return
		const controller = new AbortController()
		abort.current = controller
		setPhase({ phase: 'reading', done: 0, total: 0 })
		cancelButton.current?.focus() // the focused button is about to be disabled
		try {
			await project.store.setMeta({ manuscript: info })
			const bytes = await exportDocx(project, info, setPhase, controller.signal)
			controller.signal.throwIfAborted()
			if (needsGesture()) {
				// A share sheet opens only from a tap, and the export has taken seconds.
				setReady(bytes)
				return
			}
			await deliver(bytes)
		} catch (error) {
			if (!controller.signal.aborted) {
				showToast(t('export.failed', { message: String(error) }), 0)
			}
			setPhase(null)
			exportButton.current?.focus()
		} finally {
			abort.current = null
		}
	}

	async function deliver(bytes: Uint8Array) {
		const name = exportFileName(project.store.meta().title)
		try {
			await saveFile(name, bytes, DOCX_MIME)
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return // sheet dismissed
			throw error
		}
		showToast(t('export.done', { name }))
		onClose()
	}

	function share() {
		if (!ready) return
		deliver(ready).catch((error) => showToast(t('export.failed', { message: String(error) }), 0))
	}

	const text = ready
		? t('export.ready')
		: phase?.phase === 'reading'
			? phase.total > 0
				? t('export.reading', { done: phase.done, total: phase.total })
				: ''
			: phase
				? t('export.building')
				: ''
	const set = <K extends keyof ManuscriptInfo>(key: K, value: ManuscriptInfo[K]) =>
		setInfo((prev) => ({ ...prev, [key]: value }))

	return (
		<Dialog open onClose={close} title={t('export.title')} className="fj-dialog--export">
			<form className="fj-form" onSubmit={run}>
				<label className="fj-field">
					<span className="fj-field__label">{t('export.byline')}</span>
					<input
						className="fj-input"
						data-autofocus
						value={info.byline}
						disabled={busy}
						onChange={(e) => set('byline', e.target.value)}
					/>
				</label>
				<label className="fj-field">
					<span className="fj-field__label">{t('export.contact')}</span>
					<textarea
						className="fj-input"
						rows={4}
						value={info.contact}
						disabled={busy}
						onChange={(e) => set('contact', e.target.value)}
					/>
				</label>
				<label className="fj-field">
					<span className="fj-field__label">{t('export.surname')}</span>
					<input
						className="fj-input"
						value={info.surname}
						disabled={busy}
						onChange={(e) => set('surname', e.target.value)}
					/>
				</label>
				<label className="fj-field">
					<span className="fj-field__label">{t('export.keyword')}</span>
					<input
						className="fj-input"
						value={info.titleKeyword}
						disabled={busy}
						onChange={(e) => set('titleKeyword', e.target.value)}
					/>
				</label>
				<label className="fj-field">
					<span className="fj-field__label">{t('export.font')}</span>
					<select
						className="fj-input"
						value={info.font}
						disabled={busy}
						onChange={(e) => set('font', e.target.value === 'classic' ? 'classic' : 'modern')}
					>
						<option value="modern">{t('export.font.modern')}</option>
						<option value="classic">{t('export.font.classic')}</option>
					</select>
				</label>
				<label className="fj-field">
					<span>
						<input
							type="checkbox"
							checked={info.endMark}
							disabled={busy}
							onChange={(e) => set('endMark', e.target.checked)}
						/>{' '}
						{t('export.endMark')}
					</span>
				</label>
				{phase ? (
					<progress
						aria-label={t('export.progress')}
						aria-valuetext={text}
						value={phase.phase === 'reading' && phase.total > 0 ? phase.done : undefined}
						max={phase.phase === 'reading' && phase.total > 0 ? phase.total : undefined}
					>
						{text}
					</progress>
				) : null}
				<p role="status">{text}</p>
				<div className="fj-actions fj-actions--end">
					<button ref={cancelButton} type="button" className="fj-button" onClick={close}>
						{t('export.cancel')}
					</button>
					{ready ? (
						<button type="button" className="fj-button fj-button--primary" onClick={share}>
							{t('export.share')}
						</button>
					) : (
						<button
							ref={exportButton}
							type="submit"
							className="fj-button fj-button--primary"
							disabled={busy}
						>
							{t('export.start')}
						</button>
					)}
				</div>
			</form>
		</Dialog>
	)
}
