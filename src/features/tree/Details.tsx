// The details of a node: title, synopsis (plain text), status and labels.
import { type FormEvent, useState } from 'react'
import { t } from '../../i18n'
import type { NodeId, NodeStatus } from '../../model/types'
import { useProject } from '../../project'
import { Dialog } from '../../ui/Dialog'
import { reportError } from './actions'

const STATUSES: readonly NodeStatus[] = ['none', 'todo', 'draft', 'revised', 'done']

/** "a, b,, c" as ['a', 'b', 'c']. */
export function parseLabels(text: string): string[] {
	const labels: string[] = []
	for (const part of text.split(',')) {
		const label = part.trim()
		if (label && !labels.includes(label)) labels.push(label)
	}
	return labels
}

export function Details({ id, onClose }: { id: NodeId; onClose: () => void }) {
	const { store } = useProject()
	const node = store.node(id)
	const [title, setTitle] = useState(node?.title ?? '')
	const [synopsis, setSynopsis] = useState(node?.synopsis ?? '')
	const [status, setStatus] = useState<NodeStatus>(node?.status ?? 'none')
	const [labels, setLabels] = useState((node?.labels ?? []).join(', '))

	const [saving, setSaving] = useState(false)

	// The dialog stays open, with what was typed, when the write fails.
	const submit = async (event: FormEvent) => {
		event.preventDefault()
		if (saving) return
		setSaving(true)
		try {
			await store.update(id, {
				title: title.trim(),
				synopsis,
				status,
				labels: parseLabels(labels),
			})
			onClose()
		} catch (error) {
			reportError(error)
			setSaving(false)
		}
	}

	return (
		<Dialog open onClose={onClose} title={t('details.title')}>
			<form className="fj-form" onSubmit={submit}>
				<label className="fj-field">
					<span className="fj-field__label">{t('details.name')}</span>
					<input
						className="fj-input"
						data-autofocus
						value={title}
						onChange={(e) => setTitle(e.target.value)}
					/>
				</label>
				<label className="fj-field">
					<span className="fj-field__label">{t('details.synopsis')}</span>
					<textarea
						className="fj-input"
						rows={4}
						value={synopsis}
						onChange={(e) => setSynopsis(e.target.value)}
					/>
				</label>
				<label className="fj-field">
					<span className="fj-field__label">{t('details.status')}</span>
					<select
						className="fj-input"
						value={status}
						onChange={(e) => setStatus(e.target.value as NodeStatus)}
					>
						{STATUSES.map((value) => (
							<option key={value} value={value}>
								{t(`status.${value}`)}
							</option>
						))}
					</select>
				</label>
				<label className="fj-field">
					<span className="fj-field__label">{t('details.labels')}</span>
					<input
						className="fj-input"
						value={labels}
						aria-describedby="fj-details-labels-hint"
						onChange={(e) => setLabels(e.target.value)}
					/>
					<span id="fj-details-labels-hint" className="fj-tree__hint">
						{t('details.labelsHint')}
					</span>
				</label>
				<div className="fj-actions fj-actions--end">
					<button type="button" className="fj-button" onClick={onClose}>
						{t('common.cancel')}
					</button>
					<button type="submit" className="fj-button fj-button--primary">
						{t('details.save')}
					</button>
				</div>
			</form>
		</Dialog>
	)
}
