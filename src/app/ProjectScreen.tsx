// The project screen (docs/specs/04-project-state.md, "Screens and regions"): it opens the project,
// provides it to everything inside, and lays out the named regions, each with the component its
// package owns. Under 720 CSS px the sidebar and the side panel are bottom sheets.
import {
	lazy,
	Suspense,
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import { ActivePaneProvider, EditorPanes } from '../editor/EditorPanes'
import { BackupMenuItems } from '../features/backup/BackupMenuItems'
import { BackupReminder } from '../features/backup/BackupReminder'
import { ExportMenuItem } from '../features/export/ExportMenuItem'
import { FindBar } from '../features/find/FindBar'
import { ImportMenuItem } from '../features/import/ImportMenuItem'
import { NavigationControls } from '../features/navigation/NavigationControls'
import { SearchPanel } from '../features/search/SearchPanel'
import { SnapshotShortcut, SnapshotsMenuItem } from '../features/snapshots/SnapshotsMenuItem'
import { SnapshotsPanel } from '../features/snapshots/SnapshotsPanel'
import { TargetsIndicator } from '../features/targets/TargetsIndicator'
import { Toolbar } from '../features/toolbar/Toolbar'
import { SidebarToggle } from '../features/tree/SidebarToggle'
import { setSheetOpen, useSidebarOpen } from '../features/tree/sidebar'
import { t } from '../i18n'
import { useNarrow } from '../platform/env'
import { whenIdle } from '../platform/idle'
import { useShortcut } from '../platform/shortcuts'
import { errorCode, openProject, type Project, ProjectContext, useProject } from '../project'
import type { StorageErrorCode } from '../storage/protocol'
import { Menu, MenuItem } from '../ui/Menu'
import { openPanel, type PanelName, usePanel } from '../ui/panels'
import { Sheet } from '../ui/Sheet'
import { showToast } from '../ui/Toast'
import { closeProject, projectsClosed, takeKept, trackClose } from './closing'
import { clearLastProject, setLastProject } from './last-project'
import { newProjectFor, projectCreated } from './new-project'
import { routeHref } from './route'
import { NotSavingNotice, SaveIndicator } from './SaveIndicator'
import { StorageErrorScreen } from './StorageErrorScreen'
import { BackToLibrary, TopBar } from './TopBar'

// The tree is its own chunk: on a phone it sits in a closed sheet when the project opens, and the
// project opens sooner without it. It is fetched once the browser is idle, so the first open of the
// sheet is not slow; a wide window that starts with the sidebar open fetches it at once.
const loadTree = () => import('../features/tree/TreePanel')
const TreePanel = lazy(() => loadTree().then((m) => ({ default: m.TreePanel })))

type State =
	| { kind: 'opening' }
	| { kind: 'waiting' }
	| { kind: 'open'; project: Project }
	| { kind: 'error'; code: StorageErrorCode | undefined; message: string }

export function ProjectScreen({ projectId }: { projectId: string }) {
	const [state, setState] = useState<State>({ kind: 'opening' })
	const [attempt, setAttempt] = useState(0)

	// biome-ignore lint/correctness/useExhaustiveDependencies: attempt reopens on "Try again".
	useEffect(() => {
		const leave = (project: Project) => {
			// Leaving the project (not the page) means none is open at the next start.
			clearLastProject(projectId)
			closeProject(project)
		}
		const controller = new AbortController()
		let project: Project | null = null
		setState({ kind: 'opening' })
		const settled = projectsClosed()
			.then(
				() =>
					// A project whose close could not save everything is still open: show it again.
					takeKept(projectId) ??
					openProject(projectId, newProjectFor(projectId), {
						signal: controller.signal,
						onLockWaiting: () => setState({ kind: 'waiting' }),
					}),
			)
			.then(
				(opened) => {
					// Abandoned just as it opened: closing it is tracked, so the next open waits.
					if (controller.signal.aborted) return closeProject(opened)
					project = opened
					projectCreated(projectId)
					setLastProject(projectId)
					setState({ kind: 'open', project: opened })
				},
				(error: unknown) => {
					if (controller.signal.aborted) return
					setState({
						kind: 'error',
						code: errorCode(error),
						message: error instanceof Error ? error.message : String(error),
					})
				},
			)
		return () => {
			controller.abort()
			if (project) leave(project)
			// An open still running is closing too: the library and the next open wait for it.
			else trackClose(settled)
		}
	}, [projectId, attempt])

	if (state.kind === 'open') {
		return (
			<ProjectContext.Provider value={state.project}>
				<ActivePaneProvider>
					<OpenProject />
				</ActivePaneProvider>
			</ProjectContext.Provider>
		)
	}

	return (
		<>
			<TopBar>
				<BackToLibrary />
				<h1 className="fj-topbar__title fj-topbar__title--project">{t('app.name')}</h1>
			</TopBar>
			<main className="fj-project fj-project--status">
				{state.kind === 'opening' ? (
					<p className="fj-project__status" role="status">
						{t('project.loading')}
					</p>
				) : null}
				{state.kind === 'waiting' ? (
					<div className="fj-problem" role="status">
						<p className="fj-problem__body">{t('project.waiting')}</p>
						<div className="fj-actions">
							<a className="fj-button" href={routeHref({ screen: 'library' })}>
								{t('common.backToLibrary')}
							</a>
						</div>
					</div>
				) : null}
				{state.kind === 'error' ? (
					<StorageErrorScreen
						code={state.code}
						message={state.message}
						back
						onRetry={() => setAttempt((n) => n + 1)}
						projectId={projectId}
					/>
				) : null}
			</main>
		</>
	)
}

const PANEL_TITLE = {
	search: 'project.panel.search',
	snapshots: 'project.panel.snapshots',
} as const

function PanelContent({ name }: { name: PanelName }) {
	return name === 'search' ? <SearchPanel /> : <SnapshotsPanel />
}

function OpenProject() {
	const project = useProject()
	const { store, storage } = project
	const title = useSyncExternalStore(
		store.subscribe,
		() => store.meta().title,
		() => store.meta().title,
	)
	const narrow = useNarrow()
	const panel = usePanel()
	const treeOpen = useSidebarOpen(narrow)
	const saving = useRef(false)

	useEffect(() => () => openPanel(null), [])
	useEffect(() => whenIdle(() => void loadTree()), [])

	const save = useCallback(async () => {
		if (saving.current) return
		saving.current = true
		try {
			await storage.flush()
			showToast(t('save.done'))
		} catch (error) {
			showToast(
				t('save.flushFailed', { message: error instanceof Error ? error.message : String(error) }),
			)
		} finally {
			saving.current = false
		}
	}, [storage])
	useShortcut('app.save', () => void save())

	return (
		<>
			<TopBar>
				<BackToLibrary />
				<SidebarToggle />
				<NavigationControls />
				<h1 className="fj-topbar__title fj-topbar__title--project">{title}</h1>
				<TargetsIndicator />
				<SaveIndicator />
				<Menu
					label={t('project.menu')}
					button={<span aria-hidden="true">⋯</span>}
					buttonClassName="fj-button fj-button--icon"
				>
					<ExportMenuItem />
					<ImportMenuItem />
					<SnapshotsMenuItem />
					<BackupMenuItems />
					<MenuItem
						onSelect={() => {
							location.hash = routeHref({ screen: 'library' })
						}}
					>
						{t('project.close')}
					</MenuItem>
				</Menu>
			</TopBar>
			<SnapshotShortcut />
			<NotSavingNotice />
			<BackupReminder />
			<div className="fj-project">
				{narrow ? (
					<Sheet
						open={treeOpen}
						onClose={() => setSheetOpen(false)}
						title={t('project.scenes')}
						className="fj-sheet--tree"
					>
						{treeOpen ? (
							<Suspense fallback={null}>
								<TreePanel />
							</Suspense>
						) : null}
					</Sheet>
				) : treeOpen ? (
					<aside className="fj-project__sidebar" aria-label={t('project.scenes')}>
						<Suspense fallback={null}>
							<TreePanel />
						</Suspense>
					</aside>
				) : null}
				<main className="fj-project__main">
					<Toolbar />
					<EditorPanes />
					<FindBar />
				</main>
				{panel && narrow ? (
					<Sheet open onClose={() => openPanel(null)} title={t(PANEL_TITLE[panel])}>
						<PanelContent name={panel} />
					</Sheet>
				) : null}
				{panel && !narrow ? (
					<aside className="fj-project__panel" aria-label={t(PANEL_TITLE[panel])}>
						<PanelContent name={panel} />
					</aside>
				) : null}
			</div>
		</>
	)
}
