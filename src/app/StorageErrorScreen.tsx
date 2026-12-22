// One screen per StorageError code, with a plain explanation and the actions that make sense
// (architecture.md section 12). The library shows it under its own heading; the project screen
// shows it in place of the project.
import { type ReactNode, useState } from 'react'
import { needsFreshTap } from '../features/backup/flow'
import { type ProjectFile, readProjectFile, saveProjectFile } from '../features/backup/project-file'
import { type MessageKey, t } from '../i18n'
import { reloadApp } from '../platform/lifecycle'
import type { StorageErrorCode } from '../storage/protocol'
import { routeHref } from './route'

const TEXT: Partial<Record<StorageErrorCode, [MessageKey, MessageKey]>> = {
	unavailable: ['storage.unavailable.title', 'storage.unavailable.body'],
	quota: ['storage.quota.title', 'storage.quota.body'],
	corrupt: ['storage.corrupt.title', 'storage.corrupt.body'],
	'migration-failed': ['storage.migration.title', 'storage.migration.body'],
	'newer-schema': ['storage.newer.title', 'storage.newer.body'],
	'not-found': ['storage.notFound.title', 'storage.notFound.body'],
}

export interface StorageErrorScreenProps {
	code: StorageErrorCode | undefined
	message: string
	/** The heading level: 2 on a screen of its own, 3 under the library's heading. */
	level?: 2 | 3
	/** Shows "Back to library" (on the project screen). */
	back?: boolean
	/** Shows "Try again" for failures that may pass. */
	onRetry?: () => void
	/** The project that failed to open: offers its raw file for the codes that keep it. */
	projectId?: string
}

/** The codes whose screen offers the project's file as it is (architecture.md section 12). */
const DOWNLOADABLE: readonly StorageErrorCode[] = ['corrupt', 'migration-failed', 'newer-schema']

export function StorageErrorScreen({
	code,
	message,
	level = 2,
	back = false,
	onRetry,
	projectId,
}: StorageErrorScreenProps) {
	const [downloadProblem, setDownloadProblem] = useState<string | null>(null)
	const [downloading, setDownloading] = useState(false)
	const [ready, setReady] = useState<ProjectFile | null>(null)
	const [title, body] = (code && TEXT[code]) ?? (['storage.io.title', 'storage.io.body'] as const)
	const Heading = level === 2 ? 'h2' : 'h3'
	const actions: ReactNode[] = []
	if (code === 'newer-schema') {
		actions.push(
			<button key="reload" type="button" className="fj-button" onClick={() => void reloadApp()}>
				{t('app.error.reload')}
			</button>,
		)
	}
	if (projectId && code && DOWNLOADABLE.includes(code)) {
		const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
		const save = (file: ProjectFile) => {
			setReady(null)
			return saveProjectFile(file).catch((error: unknown) => {
				if (error instanceof DOMException && error.name === 'AbortError') return
				setDownloadProblem(t('storage.saveFailed', { message: reason(error) }))
			})
		}
		actions.push(
			ready ? (
				// The share sheet needs a fresh tap once the read has outlived the first one.
				<button
					key="share"
					type="button"
					className="fj-button fj-button--primary"
					onClick={() => void save(ready)}
				>
					{t('backup.share')}
				</button>
			) : (
				<button
					key="download"
					type="button"
					className="fj-button fj-button--primary"
					disabled={downloading}
					onClick={() => {
						setDownloading(true)
						setDownloadProblem(null)
						readProjectFile(projectId)
							.then((file) => (needsFreshTap() ? setReady(file) : save(file)))
							.catch((error: unknown) => {
								setDownloadProblem(t('storage.downloadFailed', { message: reason(error) }))
							})
							.finally(() => setDownloading(false))
					}}
				>
					{t('storage.download')}
				</button>
			),
		)
	}
	if (onRetry && (code === undefined || code === 'io' || code === 'quota')) {
		actions.push(
			<button key="retry" type="button" className="fj-button" onClick={onRetry}>
				{t('common.tryAgain')}
			</button>,
		)
	}
	if (back) {
		actions.push(
			<a
				key="back"
				className="fj-button fj-button--primary"
				href={routeHref({ screen: 'library' })}
			>
				{t('common.backToLibrary')}
			</a>,
		)
	}
	return (
		<section className="fj-problem" role="alert" data-code={code ?? 'io'}>
			<Heading className="fj-problem__title">{t(title)}</Heading>
			<p className="fj-problem__body">{t(body, { message })}</p>
			{actions.length > 0 ? <div className="fj-actions">{actions}</div> : null}
			<p className="fj-problem__body" role="status">
				{downloadProblem}
			</p>
		</section>
	)
}
