// The Trash view: trashed nodes with "Restore" and "Delete for good", and "Empty Trash".
// Deleting for good asks first and says that snapshots go too.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { t } from '../../i18n'
import type { NodeId, NodeRow } from '../../model/types'
import { useProject } from '../../project'
import { Dialog } from '../../ui/Dialog'
import { reportError } from './actions'

type Confirm = { ids: NodeId[]; message: string }

/** The nodes to list: trashed ones whose parent is not trashed (what is below a trashed folder
 * goes with it). */
export function trashRoots(
	trashed: readonly NodeRow[],
	node: (id: NodeId) => NodeRow | undefined,
): NodeRow[] {
	return trashed.filter((row) => {
		let parent = row.parentId === null ? undefined : node(row.parentId)
		while (parent) {
			if (parent.trashedAt !== null) return false
			parent = parent.parentId === null ? undefined : node(parent.parentId)
		}
		return true
	})
}

export function TrashDialog({ onClose }: { onClose: () => void }) {
	const { store } = useProject()
	useSyncExternalStore(store.subscribe, store.version, store.version)
	const [confirm, setConfirm] = useState<Confirm | null>(null)
	const items = trashRoots(store.trashed(), store.node)
	const [status, setStatus] = useState('')
	const body = useRef<HTMLDivElement>(null)
	const cancel = useRef<HTMLButtonElement>(null)
	// The control that had the focus is gone after a swap or a restore: the focus is put back by hand.
	const refocus = useRef(false)

	const settle = (message: string) => {
		setStatus((previous) => (previous === message ? `${message}\u200b` : message))
	}
	const purge = (ids: NodeId[]) => {
		refocus.current = true
		setConfirm(null)
		store
			.purge(ids)
			.then(() => settle(t('trash.deleted')))
			.catch(reportError)
	}
	const restore = (row: NodeRow, title: string) => {
		refocus.current = true
		store
			.restore(row.id)
			.then(() => settle(t('trash.restored', { title })))
			.catch(reportError)
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the view or the list changes.
	useEffect(() => {
		if (confirm) {
			cancel.current?.focus()
		} else if (refocus.current) {
			refocus.current = false
			const target = body.current?.querySelector<HTMLElement>('button')
			target?.focus()
		}
	}, [confirm, items.length])

	return (
		<Dialog open onClose={onClose} title={t('trash.title')}>
			<div ref={body}>
				{confirm ? (
					<div>
						<p className="fj-dialog__text">{confirm.message}</p>
						<div className="fj-actions fj-actions--end">
							<button
								type="button"
								className="fj-button"
								ref={cancel}
								onClick={() => {
									refocus.current = true
									setConfirm(null)
								}}
							>
								{t('common.cancel')}
							</button>
							<button
								type="button"
								className="fj-button fj-button--danger"
								onClick={() => purge(confirm.ids)}
							>
								{t('trash.purge')}
							</button>
						</div>
					</div>
				) : items.length === 0 ? (
					<p className="fj-dialog__text">{t('trash.empty')}</p>
				) : (
					<>
						<ul className="fj-trash">
							{items.map((row) => {
								const title =
									row.title ||
									t(row.kind === 'folder' ? 'tree.untitledFolder' : 'tree.untitledScene')
								return (
									<li key={row.id} className="fj-trash__item">
										<span className="fj-trash__title">
											{title}
											<span className="fj-trash__kind">
												{t(row.kind === 'folder' ? 'trash.folder' : 'trash.scene')}
											</span>
										</span>
										<button
											type="button"
											className="fj-button"
											aria-label={t('trash.restoreItem', { title })}
											onClick={() => restore(row, title)}
										>
											{t('trash.restore')}
										</button>
										<button
											type="button"
											className="fj-button"
											aria-label={t('trash.purgeItem', { title })}
											onClick={() =>
												setConfirm({ ids: [row.id], message: t('trash.confirmOne', { title }) })
											}
										>
											{t('trash.purge')}
										</button>
									</li>
								)
							})}
						</ul>
						<div className="fj-actions fj-actions--end">
							<button
								type="button"
								className="fj-button fj-button--danger"
								onClick={() =>
									setConfirm({ ids: items.map((r) => r.id), message: t('trash.confirmAll') })
								}
							>
								{t('trash.emptyAll')}
							</button>
						</div>
					</>
				)}
			</div>
			<div className="fj-tree__live" role="status" aria-live="polite">
				{status}
			</div>
		</Dialog>
	)
}
