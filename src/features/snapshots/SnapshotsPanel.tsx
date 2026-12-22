// A scene's snapshots, in the side panel (a bottom sheet when narrow): list, take, compare,
// restore, rename and delete (docs/specs/11-snapshots.md).
import { type FormEvent, useState } from 'react'
import { t } from '../../i18n'
import type { SceneId } from '../../model/types'
import { useProject } from '../../project'
import type { SnapshotMeta } from '../../storage/protocol'
import { Dialog } from '../../ui/Dialog'
import { Menu, MenuItem } from '../../ui/Menu'
import { CompareDialog } from './CompareDialog'
import { kindLabel, whenLabel, wordsLabel } from './labels'
import { useCurrentScene, useSnapshots } from './use-snapshots'
import './snapshots.css'

type Action =
	| { kind: 'compare'; snapshot: SnapshotMeta }
	| { kind: 'rename'; snapshot: SnapshotMeta }
	| { kind: 'delete'; snapshot: SnapshotMeta }

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function SnapshotsPanel() {
	const sceneId = useCurrentScene()
	if (sceneId === null) {
		return (
			<div className="fj-snap">
				<p className="fj-snap__note">{t('snapshots.noScene')}</p>
			</div>
		)
	}
	return <ScenePanel key={sceneId} sceneId={sceneId} />
}

function ScenePanel({ sceneId }: { sceneId: SceneId }) {
	const project = useProject()
	const [list, reload] = useSnapshots(sceneId)
	const [action, setAction] = useState<Action | null>(null)
	const [name, setName] = useState('')
	const [busy, setBusy] = useState(false)
	// Shown in the panel, not as toasts: a toast cannot be seen or heard behind a modal sheet.
	const [notice, setNotice] = useState('')
	const [problem, setProblem] = useState<string | null>(null)
	const title = project.store.node(sceneId)?.title || t('snapshots.untitled')

	async function take(event: FormEvent) {
		event.preventDefault()
		if (busy) return
		setBusy(true)
		try {
			setProblem(null)
			await project.storage.createSnapshot(sceneId, 'manual', name.trim() || undefined)
			setName('')
			setNotice(t('snapshots.taken'))
			await reload()
		} catch (error) {
			setNotice('')
			setProblem(t('snapshots.takeFailed', { message: message(error) }))
		} finally {
			setBusy(false)
		}
	}

	return (
		<div className="fj-snap">
			<p className="fj-snap__scene">{t('snapshots.scene', { title })}</p>
			<form className="fj-snap__take" onSubmit={take}>
				<label className="fj-field">
					<span className="fj-field__label">{t('snapshots.nameLabel')}</span>
					<input
						className="fj-input"
						value={name}
						maxLength={200}
						onChange={(event) => setName(event.target.value)}
					/>
				</label>
				<button type="submit" className="fj-button fj-button--primary" disabled={busy}>
					{t('snapshots.take')}
				</button>
			</form>
			<p className="fj-snap__note" role="status">
				{notice}
			</p>
			{problem ? (
				<p className="fj-snap__note" role="alert">
					{problem}
				</p>
			) : null}
			{list.status === 'loading' ? (
				<p className="fj-snap__note" role="status">
					{t('snapshots.loading')}
				</p>
			) : null}
			{list.status === 'failed' ? (
				<p className="fj-snap__note" role="alert">
					{t('snapshots.loadFailed', { message: list.message })}
				</p>
			) : null}
			{list.status === 'ready' && list.snapshots.length === 0 ? (
				<p className="fj-snap__note">{t('snapshots.empty')}</p>
			) : null}
			{list.status === 'ready' && list.snapshots.length > 0 ? (
				<ul className="fj-snap__list" aria-label={t('snapshots.list')}>
					{list.snapshots.map((snapshot) => (
						<li key={snapshot.id} className="fj-snap__item">
							<button
								type="button"
								className="fj-snap__open"
								onClick={() => setAction({ kind: 'compare', snapshot })}
							>
								<span className="fj-snap__name">{kindLabel(snapshot)}</span>
								<span className="fj-snap__meta">
									{whenLabel(snapshot.createdAt)} · {wordsLabel(snapshot.words)}
								</span>
							</button>
							<Menu
								label={t('snapshots.actions', { name: kindLabel(snapshot) })}
								button={<span aria-hidden="true">⋯</span>}
								buttonClassName="fj-button fj-button--icon"
							>
								<MenuItem onSelect={() => setAction({ kind: 'rename', snapshot })}>
									{t('snapshots.rename')}
								</MenuItem>
								<MenuItem danger onSelect={() => setAction({ kind: 'delete', snapshot })}>
									{t('snapshots.delete')}
								</MenuItem>
							</Menu>
						</li>
					))}
				</ul>
			) : null}
			<Actions
				action={action}
				setAction={setAction}
				reload={reload}
				onNotice={(text) => {
					setProblem(null)
					setNotice(text)
				}}
				onProblem={(text) => {
					setNotice('')
					setProblem(text)
				}}
			/>
		</div>
	)
}

function Actions({
	action,
	setAction,
	reload,
	onNotice,
	onProblem,
}: {
	action: Action | null
	setAction: (a: Action | null) => void
	reload: () => Promise<void>
	onNotice: (text: string) => void
	onProblem: (text: string) => void
}) {
	const project = useProject()
	const [working, setWorking] = useState(false)
	if (!action) return null
	const { snapshot } = action
	const close = () => setAction(null)

	async function run(work: () => Promise<void>, failed: 'snapshots.failed') {
		setWorking(true)
		try {
			await work()
			setAction(null)
		} catch (error) {
			onProblem(t(failed, { message: message(error) }))
			setAction(null)
		} finally {
			setWorking(false)
			await reload()
		}
	}

	if (action.kind === 'compare') {
		return (
			<CompareDialog
				snapshot={snapshot}
				onClose={(restored) => {
					close()
					if (restored) onNotice(t('snapshots.restored'))
					void reload()
				}}
			/>
		)
	}
	if (action.kind === 'rename')
		return <RenameDialog snapshot={snapshot} close={close} run={run} working={working} />
	return (
		<Dialog open onClose={close} title={t('snapshots.delete.title')} locked={working}>
			<p>{t('snapshots.delete.body')}</p>
			<div className="fj-actions fj-actions--end">
				<button type="button" className="fj-button" disabled={working} onClick={close}>
					{t('common.cancel')}
				</button>
				<button
					type="button"
					className="fj-button fj-button--danger"
					disabled={working}
					onClick={() =>
						void run(() => project.storage.deleteSnapshot(snapshot.id), 'snapshots.failed')
					}
				>
					{t('snapshots.delete')}
				</button>
			</div>
		</Dialog>
	)
}

function RenameDialog({
	snapshot,
	close,
	run,
	working,
}: {
	snapshot: SnapshotMeta
	close: () => void
	working: boolean
	run: (work: () => Promise<void>, failed: 'snapshots.failed') => Promise<void>
}) {
	const project = useProject()
	const [name, setName] = useState(snapshot.name ?? '')
	return (
		<Dialog open onClose={close} title={t('snapshots.rename.title')} locked={working}>
			<form
				className="fj-form"
				onSubmit={(event) => {
					event.preventDefault()
					void run(() => project.storage.renameSnapshot(snapshot.id, name), 'snapshots.failed')
				}}
			>
				<label className="fj-field">
					<span className="fj-field__label">{t('snapshots.nameLabel')}</span>
					<input
						className="fj-input"
						value={name}
						maxLength={200}
						data-autofocus
						onChange={(event) => setName(event.target.value)}
					/>
				</label>
				<div className="fj-actions fj-actions--end">
					<button type="button" className="fj-button" disabled={working} onClick={close}>
						{t('common.cancel')}
					</button>
					<button type="submit" className="fj-button fj-button--primary" disabled={working}>
						{t('snapshots.rename.save')}
					</button>
				</div>
			</form>
		</Dialog>
	)
}
