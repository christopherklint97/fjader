// The library (docs/specs/04-project-state.md, "Library"): every stored project, most recently
// changed first, with "New project", "Restore from backup", and rename and delete per project.
import {
	type FormEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import { StorageSettingsEntry } from '../features/backup/StorageSettingsEntry'
import { ImportEntry } from '../features/import/ImportEntry'
import { t } from '../i18n'
import type { ProjectId, ProjectInfo } from '../model/types'
import { BackupFileError, readBackupInfo } from '../project/backup-file'
import { errorCode } from '../project/store'
import { clientLockName, createStorageClient } from '../storage/client'
import { deleteProject, listProjects, newProjectId } from '../storage/library'
import type { StorageErrorCode } from '../storage/protocol'
import { lockName } from '../storage/worker/env'
import { latestVersion, MIGRATIONS } from '../storage/worker/migrate'
import { Dialog } from '../ui/Dialog'
import { Menu, MenuItem } from '../ui/Menu'
import { showToast } from '../ui/Toast'
import { discardKept, keptProjects, projectsClosed, subscribeKept } from './closing'
import { clearLastProject } from './last-project'
import { languageOptions, requestNewProject } from './new-project'
import { routeHref } from './route'
import { downloadText } from './SaveIndicator'
import { StorageErrorScreen } from './StorageErrorScreen'
import { TopBar } from './TopBar'

type Listing =
	| { kind: 'loading' }
	| { kind: 'ready'; projects: ProjectInfo[] }
	| { kind: 'error'; code: StorageErrorCode | undefined; message: string }

type Open =
	| { kind: 'new' }
	| { kind: 'rename'; project: ProjectInfo }
	| { kind: 'delete'; project: ProjectInfo }
	| null

/** Restore reads the whole file into memory (storage imports it from bytes); above this size it
 * refuses before reading, rather than risk the tab running out of memory. */
export const MAX_RESTORE_MB = 512

/** Whether a tab or window holds or waits for the project's locks. */
async function inUse(id: ProjectId): Promise<boolean> {
	const state = await navigator.locks?.query?.()
	const names = [clientLockName(id), lockName(id)]
	return [...(state?.held ?? []), ...(state?.pending ?? [])].some((lock) =>
		names.includes(lock.name ?? ''),
	)
}

const words = new Intl.NumberFormat()
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function titleOf(project: ProjectInfo): string {
	return project.title || t('library.untitled')
}

/** Today as YYYY-MM-DD in local time, for "(restored <date>)". */
function today(): string {
	const d = new Date()
	const pad = (n: number) => String(n).padStart(2, '0')
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Opens a project in a client of its own, runs fn, and closes it. Rejects with code `locked`
 * (as a plain Error) when another tab or window holds the project. */
async function withProject(
	id: string,
	fn: (client: ReturnType<typeof createStorageClient>) => Promise<void>,
): Promise<void> {
	const client = createStorageClient()
	let locked = false
	const off = client.on((e) => {
		if (e.type !== 'lock-waiting') return
		locked = true
		void client.close()
	})
	try {
		await client.open({ projectId: id })
		await fn(client)
	} catch (error) {
		if (locked) throw new LockedError()
		throw error
	} finally {
		off()
		await client.close().catch(() => {})
	}
}

class LockedError extends Error {
	constructor() {
		super('the project is open elsewhere')
	}
}

export function LibraryScreen() {
	const [listing, setListing] = useState<Listing>({ kind: 'loading' })
	const [dialog, setDialog] = useState<Open>(null)
	const [problem, setProblem] = useState<string | null>(null)
	const [restoring, setRestoring] = useState(false)
	const fileInput = useRef<HTMLInputElement>(null)

	const reload = useCallback(async () => {
		try {
			await projectsClosed()
			setListing({ kind: 'ready', projects: await listProjects() })
		} catch (error) {
			setListing({ kind: 'error', code: errorCode(error), message: message(error) })
		}
	}, [])

	useEffect(() => {
		void reload()
	}, [reload])

	const failed = (error: unknown) =>
		setProblem(
			error instanceof LockedError
				? t('library.openElsewhere')
				: t('library.failed', { message: message(error) }),
		)

	const createProject = (title: string, lang: string) => {
		const id = newProjectId()
		requestNewProject(id, { title, lang })
		// Asked when the first project is created (architecture.md section 12).
		if (listing.kind === 'ready' && listing.projects.length === 0) {
			void navigator.storage?.persist?.().catch(() => false)
		}
		setDialog(null)
		location.hash = routeHref({ screen: 'project', projectId: id })
	}

	const rename = async (project: ProjectInfo, title: string) => {
		setDialog(null)
		setProblem(null)
		try {
			await withProject(project.id, (client) => client.setMeta({ title }))
		} catch (error) {
			failed(error)
		}
		await reload()
	}

	const remove = async (project: ProjectInfo) => {
		setDialog(null)
		setProblem(null)
		try {
			await deleteProject(project.id)
			clearLastProject(project.id)
		} catch (error) {
			// deleteProject rejects with io both when the project is open somewhere and when
			// removing it fails; the locks tell the two apart.
			const elsewhere = errorCode(error) === 'io' && (await inUse(project.id).catch(() => false))
			setProblem(
				elsewhere
					? t('library.openElsewhere')
					: t('library.deleteFailed', { message: message(error) }),
			)
		}
		await reload()
	}

	const restore = async (file: File) => {
		setProblem(null)
		setRestoring(true)
		try {
			if (file.size > MAX_RESTORE_MB * 1024 * 1024) {
				setProblem(t('library.tooLarge', { size: MAX_RESTORE_MB }))
				return
			}
			const bytes = new Uint8Array(await file.arrayBuffer())
			// The title is read here, before storage sees the file, so that the restored project
			// gets its new name at import and the rename does not count as a change since the
			// backup (docs/specs/04-project-state.md, "Screens and regions").
			const info = readBackupInfo(bytes, latestVersion(MIGRATIONS))
			const title = t('library.restoredTitle', {
				title: info.title || t('library.untitled'),
				date: today(),
			})
			const client = createStorageClient()
			try {
				await client.open({ projectId: newProjectId(), importFrom: bytes, importTitle: title })
			} finally {
				await client.close().catch(() => {})
			}
			showToast(t('library.restored', { title }))
		} catch (error) {
			const code = error instanceof BackupFileError ? error.problem : errorCode(error)
			if (code === 'not-backup' || code === 'corrupt') setProblem(t('library.notBackup'))
			else if (code === 'newer' || code === 'newer-schema') setProblem(t('library.newerBackup'))
			else setProblem(t('library.restoreFailed', { message: message(error) }))
		} finally {
			setRestoring(false)
		}
		await reload()
	}

	const usable = listing.kind === 'ready'

	return (
		<>
			<TopBar>
				<h1 className="fj-topbar__title">{t('app.name')}</h1>
			</TopBar>
			<main className="fj-library">
				<div className="fj-library__head">
					<h2 className="fj-library__heading">{t('library.heading')}</h2>
					{usable ? (
						<button
							type="button"
							className="fj-button fj-button--primary"
							onClick={() => setDialog({ kind: 'new' })}
						>
							{t('library.new')}
						</button>
					) : null}
				</div>
				<div className="fj-library__problem" role="alert">
					{problem ? <p>{problem}</p> : null}
				</div>
				<KeptProjects />
				{listing.kind === 'loading' ? (
					<p className="fj-library__loading">{t('library.loading')}</p>
				) : null}
				{listing.kind === 'error' ? (
					<StorageErrorScreen
						code={listing.code}
						message={listing.message}
						level={3}
						onRetry={() => void reload()}
					/>
				) : null}
				{listing.kind === 'ready' && listing.projects.length === 0 ? (
					<div className="fj-library__empty">
						<p>{t('library.empty')}</p>
						<p className="fj-library__hint">{t('library.emptyHint')}</p>
					</div>
				) : null}
				{listing.kind === 'ready' && listing.projects.length > 0 ? (
					<ul className="fj-projects">
						{listing.projects.map((project) => (
							<li key={project.id} className="fj-projects__item">
								<button
									type="button"
									className="fj-projects__open"
									onClick={() => {
										location.hash = routeHref({ screen: 'project', projectId: project.id })
									}}
								>
									<span className="fj-projects__title">{titleOf(project)}</span>
									<span className="fj-projects__meta">
										{project.words === 1
											? t('library.word')
											: t('library.words', { count: words.format(project.words) })}
										{' · '}
										{dates.format(project.updatedAt)}
									</span>
								</button>
								<Menu
									label={t('library.actions', { title: titleOf(project) })}
									button={<span aria-hidden="true">⋯</span>}
									buttonClassName="fj-button fj-button--icon"
								>
									<MenuItem onSelect={() => setDialog({ kind: 'rename', project })}>
										{t('library.rename')}
									</MenuItem>
									<MenuItem danger onSelect={() => setDialog({ kind: 'delete', project })}>
										{t('library.delete')}
									</MenuItem>
								</Menu>
							</li>
						))}
					</ul>
				) : null}
				{usable ? (
					<div className="fj-library__more">
						<button
							type="button"
							className="fj-button"
							disabled={restoring}
							onClick={() => fileInput.current?.click()}
						>
							{restoring ? t('library.restoring') : t('library.restore')}
						</button>
						{/* No accept filter: phones do not know the .fjader type and would grey it out. */}
						<input
							ref={fileInput}
							type="file"
							hidden
							aria-label={t('library.restore')}
							onChange={(event) => {
								const file = event.currentTarget.files?.[0]
								event.currentTarget.value = ''
								if (file) void restore(file)
							}}
						/>
						<ImportEntry
							onCreated={(id) => {
								location.hash = routeHref({ screen: 'project', projectId: id })
							}}
						/>
						<StorageSettingsEntry />
					</div>
				) : null}
			</main>
			{dialog?.kind === 'new' ? (
				<NewProjectDialog onCancel={() => setDialog(null)} onCreate={createProject} />
			) : null}
			{dialog?.kind === 'rename' ? (
				<RenameDialog
					project={dialog.project}
					onCancel={() => setDialog(null)}
					onRename={(title) => void rename(dialog.project, title)}
				/>
			) : null}
			{dialog?.kind === 'delete' ? (
				<Dialog open onClose={() => setDialog(null)} title={t('delete.title')}>
					<p className="fj-dialog__text">{t('delete.body', { title: titleOf(dialog.project) })}</p>
					<div className="fj-actions fj-actions--end">
						<button
							type="button"
							className="fj-button"
							data-autofocus
							onClick={() => setDialog(null)}
						>
							{t('common.cancel')}
						</button>
						<button
							type="button"
							className="fj-button fj-button--danger"
							onClick={() => void remove(dialog.project)}
						>
							{t('delete.confirm')}
						</button>
					</div>
				</Dialog>
			) : null}
		</>
	)
}

function NewProjectDialog({
	onCancel,
	onCreate,
}: {
	onCancel: () => void
	onCreate: (title: string, lang: string) => void
}) {
	const browser = typeof navigator === 'undefined' ? 'en' : navigator.language || 'en'
	const [title, setTitle] = useState('')
	const [lang, setLang] = useState(browser)
	const submit = (event: FormEvent) => {
		event.preventDefault()
		if (title.trim()) onCreate(title.trim(), lang)
	}
	return (
		<Dialog open onClose={onCancel} title={t('newProject.title')}>
			<form className="fj-form" onSubmit={submit}>
				<label className="fj-field">
					<span className="fj-field__label">{t('newProject.name')}</span>
					<input
						className="fj-input"
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						required
						data-autofocus
						autoComplete="off"
					/>
				</label>
				<label className="fj-field">
					<span className="fj-field__label">{t('newProject.lang')}</span>
					<select className="fj-input" value={lang} onChange={(e) => setLang(e.target.value)}>
						{languageOptions(browser).map((o) => (
							<option key={o.value} value={o.value}>
								{o.label}
							</option>
						))}
					</select>
				</label>
				<div className="fj-actions fj-actions--end">
					<button type="button" className="fj-button" onClick={onCancel}>
						{t('common.cancel')}
					</button>
					<button type="submit" className="fj-button fj-button--primary">
						{t('newProject.create')}
					</button>
				</div>
			</form>
		</Dialog>
	)
}

function RenameDialog({
	project,
	onCancel,
	onRename,
}: {
	project: ProjectInfo
	onCancel: () => void
	onRename: (title: string) => void
}) {
	const [title, setTitle] = useState(project.title)
	const submit = (event: FormEvent) => {
		event.preventDefault()
		if (title.trim()) onRename(title.trim())
	}
	return (
		<Dialog open onClose={onCancel} title={t('rename.title')}>
			<form className="fj-form" onSubmit={submit}>
				<label className="fj-field">
					<span className="fj-field__label">{t('rename.name')}</span>
					<input
						className="fj-input"
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						required
						data-autofocus
						autoComplete="off"
					/>
				</label>
				<div className="fj-actions fj-actions--end">
					<button type="button" className="fj-button" onClick={onCancel}>
						{t('common.cancel')}
					</button>
					<button type="submit" className="fj-button fj-button--primary">
						{t('rename.save')}
					</button>
				</div>
			</form>
		</Dialog>
	)
}

/** Projects left open because their changes could not be saved (closing.ts): the writer
 * downloads the text, goes back to the project, or discards the changes. */
function KeptProjects() {
	const kept = useSyncExternalStore(subscribeKept, keptProjects, keptProjects)
	if (kept.length === 0) return null
	return (
		<div className="fj-kept">
			{kept.map((project) => {
				const { projectId, title } = project.store.meta()
				return (
					<div key={projectId} className="fj-notsaving" role="alert">
						<p className="fj-notsaving__body">
							{t('library.unsaved', { title: title || t('library.untitled') })}
						</p>
						<div className="fj-actions">
							<button
								type="button"
								className="fj-button fj-button--primary"
								onClick={() => downloadText(project)}
							>
								{t('notSaving.download')}
							</button>
							<a className="fj-button" href={routeHref({ screen: 'project', projectId })}>
								{t('library.unsavedOpen')}
							</a>
							<button
								type="button"
								className="fj-button fj-button--danger"
								onClick={() => void discardKept(projectId)}
							>
								{t('library.unsavedDiscard')}
							</button>
						</div>
					</div>
				)
			})}
		</div>
	)
}
