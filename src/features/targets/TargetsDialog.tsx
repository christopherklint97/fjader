// The targets dialog (docs/specs/12-word-targets.md, "Setting targets"): the counts in full, and
// two optional numbers. Clearing a field removes that target. Loaded on first use.
import { type FormEvent, useEffect, useId, useState } from 'react'
import { t } from '../../i18n'
import type { ProjectStore } from '../../project/types'
import { Dialog } from '../../ui/Dialog'
import { formatCount, parseTarget, wordsText } from './progress'

export interface TargetsDialogProps {
	open: boolean
	onClose: () => void
	store: Pick<ProjectStore, 'meta' | 'setMeta'>
	total: number
	/** Today's words, or null while unknown. */
	today: number | null
}

const asField = (n: number | null) => (n === null ? '' : String(n))

export function TargetsDialog({ open, onClose, store, total, today }: TargetsDialogProps) {
	const [words, setWords] = useState('')
	const [daily, setDaily] = useState('')
	const [invalid, setInvalid] = useState<{ words: boolean; daily: boolean }>({
		words: false,
		daily: false,
	})
	const [failure, setFailure] = useState<string | null>(null)
	const [saving, setSaving] = useState(false)
	const hintId = useId()
	const errorId = useId()

	// Each opening starts from the stored targets.
	useEffect(() => {
		if (!open) return
		const meta = store.meta()
		setWords(asField(meta.targetWords))
		setDaily(asField(meta.targetDaily))
		setInvalid({ words: false, daily: false })
		setFailure(null)
	}, [open, store])

	const submit = async (event: FormEvent) => {
		event.preventDefault()
		if (saving) return
		const targetWords = parseTarget(words)
		const targetDaily = parseTarget(daily)
		const bad = { words: targetWords === undefined, daily: targetDaily === undefined }
		setInvalid(bad)
		if (targetWords === undefined || targetDaily === undefined) return
		const meta = store.meta()
		const patch: { targetWords?: number | null; targetDaily?: number | null } = {}
		if (targetWords !== meta.targetWords) patch.targetWords = targetWords
		if (targetDaily !== meta.targetDaily) patch.targetDaily = targetDaily
		if (Object.keys(patch).length === 0) {
			onClose()
			return
		}
		setSaving(true)
		setFailure(null)
		try {
			await store.setMeta(patch)
			onClose()
		} catch (error) {
			setFailure(
				t('targets.failed', { message: error instanceof Error ? error.message : String(error) }),
			)
		} finally {
			setSaving(false)
		}
	}

	const meta = store.meta()
	const totalLine =
		meta.targetWords === null
			? wordsText(total)
			: t('targets.value', {
					count: formatCount(total),
					target: formatCount(meta.targetWords),
				})
	const describedBy = (bad: boolean) => (bad ? `${hintId} ${errorId}` : hintId)

	return (
		<Dialog open={open} onClose={onClose} title={t('targets.title')} className="fj-targets-dialog">
			<ul className="fj-targets-dialog__status">
				<li>{t('targets.status.total', { words: totalLine })}</li>
				{today !== null ? (
					<li>
						{t('targets.status.today', {
							words:
								meta.targetDaily === null
									? wordsText(today)
									: t('targets.value', {
											count: formatCount(today),
											target: formatCount(meta.targetDaily),
										}),
						})}
					</li>
				) : null}
			</ul>
			<form className="fj-form" onSubmit={submit} noValidate>
				<p id={hintId} className="fj-targets-dialog__hint">
					{t('targets.field.hint')}
				</p>
				<label className="fj-field">
					<span className="fj-field__label">{t('targets.field.manuscript')}</span>
					<input
						className="fj-input"
						name="targetWords"
						inputMode="numeric"
						autoComplete="off"
						value={words}
						onChange={(e) => setWords(e.target.value)}
						aria-invalid={invalid.words || undefined}
						aria-describedby={describedBy(invalid.words)}
						data-autofocus
					/>
				</label>
				<label className="fj-field">
					<span className="fj-field__label">{t('targets.field.daily')}</span>
					<input
						className="fj-input"
						name="targetDaily"
						inputMode="numeric"
						autoComplete="off"
						value={daily}
						onChange={(e) => setDaily(e.target.value)}
						aria-invalid={invalid.daily || undefined}
						aria-describedby={describedBy(invalid.daily)}
					/>
				</label>
				{invalid.words || invalid.daily ? (
					<p id={errorId} className="fj-targets-dialog__error" role="alert">
						{t('targets.invalid')}
					</p>
				) : null}
				{failure ? (
					<p className="fj-targets-dialog__error" role="alert">
						{failure}
					</p>
				) : null}
				<div className="fj-actions fj-actions--end">
					<button type="button" className="fj-button" onClick={onClose}>
						{t('common.cancel')}
					</button>
					<button type="submit" className="fj-button fj-button--primary" disabled={saving}>
						{t('targets.save')}
					</button>
				</div>
			</form>
		</Dialog>
	)
}
