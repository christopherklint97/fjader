// The storage settings dialog (docs/specs/13-backup.md, "Storage settings"): persistent storage
// and a button to ask again; each project's size on the device (from info.json, so that no other
// project is opened; the open project's from stats()); the last backup; "Check database"; and the
// app's version.
import { useEffect, useState } from 'react'
import { t } from '../../i18n'
import type { ProjectId, ProjectInfo } from '../../model/types'
import { BUILD_ID } from '../../platform/build'
import type { Project } from '../../project'
import { listProjects } from '../../storage/library'
import { Dialog } from '../../ui/Dialog'
import { daysAgo } from './reminder'
import { type BackupStatus, useBackupStatus } from './status'
import {
	askPersistence,
	checkStoredProject,
	formatBytes,
	type Persistence,
	ProjectInUse,
	persistence,
} from './storage-info'
import './backup.css'

type OpenProject = Pick<Project, 'storage' | 'store' | 'scenes'>

const DATES = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

interface Row {
	id: ProjectId
	title: string
	bytes: number
	lastBackupAt: number | null
	open: boolean
}

type CheckState = { kind: 'running' } | { kind: 'done'; text: string }

export function lastBackupText(at: number | null, now = Date.now()): string {
	if (at === null) return t('settings.never')
	const days = daysAgo(at, now)
	const ago =
		days === 0
			? t('backup.ago.today')
			: days === 1
				? t('backup.ago.yesterday')
				: t('backup.ago.days', { days })
	return `${DATES.format(at)} (${ago})`
}

export function StorageSettings({
	project,
	onClose,
}: {
	/** The project open in this tab, if any. */
	project?: OpenProject | null
	onClose: () => void
}) {
	return (
		<Dialog open onClose={onClose} title={t('settings.title')} className="fj-dialog--settings">
			<div className="fj-settings">
				<PersistenceSection />
				{project ? (
					<OpenProjectsSection project={project} />
				) : (
					<ProjectsSection project={null} status={null} />
				)}
				<section>
					<h3>{t('settings.version')}</h3>
					<p>
						<code>{BUILD_ID}</code>
					</p>
				</section>
			</div>
		</Dialog>
	)
}

function PersistenceSection() {
	const [state, setState] = useState<Persistence | null>(null)
	useEffect(() => {
		let live = true
		void persistence().then((p) => live && setState(p))
		return () => {
			live = false
		}
	}, [])
	return (
		<section>
			<h3>{t('settings.persist.heading')}</h3>
			<p role="status">
				{state === null
					? t('settings.loading')
					: state === 'granted'
						? t('settings.persist.granted')
						: state === 'denied'
							? t('settings.persist.denied')
							: t('settings.persist.unknown')}
			</p>
			{state === 'denied' ? (
				<button
					type="button"
					className="fj-button"
					onClick={() => void askPersistence().then(setState)}
				>
					{t('settings.persist.ask')}
				</button>
			) : null}
		</section>
	)
}

function ProjectsSection({
	project,
	status,
}: {
	project: OpenProject | null
	status: BackupStatus | null
}) {
	const [rows, setRows] = useState<Row[] | null>(null)
	const [checks, setChecks] = useState<Record<string, CheckState>>({})
	const [announcement, setAnnouncement] = useState('')
	const openId = project?.store.meta().projectId ?? null
	const openTitle = project?.store.meta().title ?? ''

	useEffect(() => {
		let live = true
		void (async () => {
			let infos: ProjectInfo[] = []
			try {
				infos = await listProjects()
			} catch {
				infos = []
			}
			let openBytes: number | null = null
			if (project) {
				try {
					openBytes = (await project.storage.stats()).bytes
				} catch {
					openBytes = null
				}
			}
			const list: Row[] = infos.map((info) => ({
				id: info.id,
				title: info.title,
				bytes: info.id === openId && openBytes !== null ? openBytes : info.bytes,
				lastBackupAt: info.lastBackupAt ?? null,
				open: info.id === openId,
			}))
			if (openId !== null && !list.some((r) => r.open)) {
				list.unshift({
					id: openId,
					title: openTitle,
					bytes: openBytes ?? 0,
					lastBackupAt: null,
					open: true,
				})
			}
			if (live) setRows(list)
		})()
		return () => {
			live = false
		}
	}, [project, openId, openTitle])

	async function check(row: Row) {
		const name = row.title || t('settings.untitled')
		setChecks((c) => ({ ...c, [row.id]: { kind: 'running' } }))
		setAnnouncement(t('settings.checking'))
		let text: string
		try {
			const result =
				row.open && project ? await project.storage.check() : await checkStoredProject(row.id)
			text = result.ok
				? t('settings.check.ok')
				: t('settings.check.problem', { detail: result.detail })
		} catch (error) {
			text =
				error instanceof ProjectInUse
					? t('library.openElsewhere')
					: t('settings.check.failed', {
							message: error instanceof Error ? error.message : String(error),
						})
		}
		setChecks((c) => ({ ...c, [row.id]: { kind: 'done', text } }))
		setAnnouncement(`${name}: ${text}`)
	}

	return (
		<section>
			<h3>{t('settings.projects.heading')}</h3>
			{rows === null ? (
				<p>{t('settings.loading')}</p>
			) : (
				<div className="fj-settings__table-wrap">
					<table>
						<thead>
							<tr>
								<th scope="col">{t('settings.projects.title')}</th>
								<th scope="col">{t('settings.projects.size')}</th>
								<th scope="col">{t('settings.projects.lastBackup')}</th>
								<th scope="col">{t('settings.projects.check')}</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => {
								const title = row.title || t('settings.untitled')
								const state = checks[row.id]
								const lastBackupAt = row.open && status ? status.lastBackupAt : row.lastBackupAt
								return (
									<tr key={row.id} data-project={row.id}>
										<th scope="row">{row.open ? t('settings.projects.open', { title }) : title}</th>
										<td className="fj-settings__number" data-bytes={row.bytes}>
											{formatBytes(row.bytes)}
										</td>
										<td className="fj-settings__backup">{lastBackupText(lastBackupAt)}</td>
										<td>
											{state?.kind === 'done' ? (
												<p className="fj-settings__check">{state.text}</p>
											) : null}
											<button
												type="button"
												className="fj-button"
												disabled={state?.kind === 'running'}
												// The name holds the visible text (WCAG 2.5.3) and the project.
												aria-label={
													state?.kind === 'running'
														? undefined
														: t('settings.checkProject', { title })
												}
												onClick={() => void check(row)}
											>
												{state?.kind === 'running' ? t('settings.checking') : t('settings.check')}
											</button>
										</td>
									</tr>
								)
							})}
						</tbody>
					</table>
				</div>
			)}
			<p className="fj-settings__announce" role="status">
				{announcement}
			</p>
		</section>
	)
}

function OpenProjectsSection({ project }: { project: OpenProject }) {
	return <ProjectsSection project={project} status={useBackupStatus(project)} />
}
