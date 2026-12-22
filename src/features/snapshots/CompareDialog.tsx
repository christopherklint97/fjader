// A snapshot against the current text of its scene, read-only, with the restore button
// (docs/specs/11-snapshots.md). Full screen on narrow screens.
import { useEffect, useState } from 'react'
import { t } from '../../i18n'
import { useProject } from '../../project'
import type { SnapshotMeta } from '../../storage/protocol'
import { Dialog } from '../../ui/Dialog'
import { type Change, compareWithCurrent } from './compare'
import { kindLabel } from './labels'
import { restoreSnapshot } from './restore'

export type Comparison =
	| { status: 'loading' }
	| { status: 'ready'; changes: Change[] }
	| { status: 'failed'; message: string }

/** Loads the snapshot and compares its text with the scene's current text. */
export function useComparison(snapshot: SnapshotMeta): Comparison {
	const project = useProject()
	const [result, setResult] = useState<Comparison>({ status: 'loading' })
	useEffect(() => {
		let live = true
		setResult({ status: 'loading' })
		void (async () => {
			try {
				const changes = await compareWithCurrent(project, snapshot)
				if (live) setResult({ status: 'ready', changes })
			} catch (error) {
				if (live) {
					setResult({
						status: 'failed',
						message: error instanceof Error ? error.message : String(error),
					})
				}
			}
		})()
		return () => {
			live = false
		}
	}, [project, snapshot])
	return result
}

export function CompareDialog({
	snapshot,
	onClose,
}: {
	snapshot: SnapshotMeta
	/** Called when the comparison is closed; `restored` when the version was restored. */
	onClose: (restored: boolean) => void
}) {
	const project = useProject()
	const comparison = useComparison(snapshot)
	const [confirming, setConfirming] = useState(false)
	const [working, setWorking] = useState(false)
	// Shown here, not as a toast: a toast cannot be seen or heard behind an open modal.
	const [error, setError] = useState<string | null>(null)

	async function restore() {
		setWorking(true)
		try {
			await restoreSnapshot(project, snapshot.id)
			onClose(true)
		} catch (failure) {
			setError(
				t('snapshots.restoreFailed', {
					message: failure instanceof Error ? failure.message : String(failure),
				}),
			)
			setConfirming(false)
		} finally {
			setWorking(false)
		}
	}

	return (
		<Dialog
			open
			onClose={() => onClose(false)}
			title={t('snapshots.compare.title', { name: kindLabel(snapshot) })}
			className="fj-compare"
		>
			<div className="fj-compare__body">
				<p className="fj-compare__help">{t('snapshots.compare.help')}</p>
				<div className="fj-actions">
					<button
						type="button"
						className="fj-button fj-button--primary"
						disabled={comparison.status === 'failed'}
						onClick={() => setConfirming(true)}
					>
						{t('snapshots.restore')}
					</button>
				</div>
				{error ? <p role="alert">{error}</p> : null}
				{comparison.status === 'loading' ? <p role="status">{t('snapshots.loading')}</p> : null}
				{comparison.status === 'failed' ? (
					<p role="alert">{t('snapshots.compare.failed', { message: comparison.message })}</p>
				) : null}
				{comparison.status === 'ready' ? <Changes changes={comparison.changes} /> : null}
			</div>
			{confirming ? (
				<Dialog
					open
					onClose={() => setConfirming(false)}
					title={t('snapshots.restore.title')}
					locked={working}
				>
					<p>{t('snapshots.restore.body')}</p>
					<div className="fj-actions fj-actions--end">
						<button
							type="button"
							className="fj-button"
							disabled={working}
							onClick={() => setConfirming(false)}
						>
							{t('common.cancel')}
						</button>
						<button
							type="button"
							className="fj-button fj-button--primary"
							disabled={working}
							data-autofocus
							onClick={() => void restore()}
						>
							{t('snapshots.restore.confirm')}
						</button>
					</div>
				</Dialog>
			) : null}
		</Dialog>
	)
}

function Changes({ changes }: { changes: Change[] }) {
	if (changes.every((c) => c.kind === 'skipped')) {
		return <p className="fj-compare__same">{t('snapshots.compare.identical')}</p>
	}
	return (
		<div className="fj-compare__text">
			{changes.map((change, index) =>
				change.kind === 'skipped' ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: the list is rebuilt as a whole
					<p key={index} className="fj-compare__skipped">
						{change.paragraphs === 1
							? t('snapshots.compare.skipped.one')
							: t('snapshots.compare.skipped.other', { count: change.paragraphs })}
					</p>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: the list is rebuilt as a whole
					<p key={index} className="fj-compare__paragraph">
						{change.parts.map((part, i) =>
							part.kind === 'removed' ? (
								// biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity
								<del key={i}>
									<span className="fj-visually-hidden">{t('snapshots.compare.removed')}</span>
									{part.text}
								</del>
							) : part.kind === 'added' ? (
								// biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity
								<ins key={i}>
									<span className="fj-visually-hidden">{t('snapshots.compare.added')}</span>
									{part.text}
								</ins>
							) : (
								// biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity
								<span key={i}>{part.text}</span>
							),
						)}
					</p>
				),
			)}
		</div>
	)
}
