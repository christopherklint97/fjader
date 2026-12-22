// Word targets, at the right of the top bar (docs/specs/12-word-targets.md): the manuscript's
// count, its progress towards the targets, today's words, and the selected words while text is
// selected. Choosing it opens the targets dialog, which is its own chunk: the project opens
// without it.
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { EditorPane } from '../../editor'
import { useActivePane } from '../../editor/EditorPanes'
import { t } from '../../i18n'
import { useNarrow } from '../../platform/env'
import { useProject } from '../../project'
import type { Project } from '../../project/types'
import { createAnnouncer, formatCount, fraction, selectedText, wordsText } from './progress'
import { selectionWords } from './selection'
import { createTodayTracker, type DayRow, todayWords } from './today'
import { watchSelection, watchTotal } from './watch'
import './targets.css'

const loadDialog = () => import('./TargetsDialog')
const TargetsDialog = lazy(() => loadDialog().then((m) => ({ default: m.TargetsDialog })))

/** How often an open project looks at the clock for a new day, with no change made. */
const DAY_CHECK_MS = 60_000
/** How long an announcement stays in the live region. */
const ANNOUNCE_MS = 7000
/** Targets are checked for an announcement once the counts have been still this long: a split or
 * a merge briefly counts the moved text twice, which must not announce a target. */
const SETTLE_MS = 1500

export function TargetsIndicator() {
	const project = useProject()
	const pane = useActivePane()
	return <TargetsView project={project} pane={pane} />
}

type Stores = Pick<Project, 'store' | 'scenes' | 'storage' | 'profile'>

/** The manuscript total, read at most four times a second after a change (watch.ts). */
function useThrottledTotal(store: Project['store']): number {
	const [total, setTotal] = useState(() => store.totalWords())
	useEffect(() => watchTotal(store, setTotal), [store])
	return total
}

/** Today's row while it is needed (a daily target is set, or the dialog is open). */
function useTodayRow(storage: Stores['storage'], needed: boolean, total: number): DayRow | null {
	const [row, setRow] = useState<DayRow | null>(null)
	const tracker = useRef<ReturnType<typeof createTodayTracker> | null>(null)
	useEffect(() => {
		if (!needed) return
		const created = createTodayTracker({ storage })
		tracker.current = created
		const stop = created.subscribe(() => setRow(created.row()))
		const timer = setInterval(() => created.check(), DAY_CHECK_MS)
		// Waking a device that slept past midnight: the new day at once, not at the next minute.
		const onVisible = () => {
			if (document.visibilityState === 'visible') created.check()
		}
		document.addEventListener('visibilitychange', onVisible)
		return () => {
			stop()
			clearInterval(timer)
			document.removeEventListener('visibilitychange', onVisible)
			created.destroy()
			tracker.current = null
			setRow(null)
		}
	}, [storage, needed])
	// A change: the date may have moved on since the row was read.
	// biome-ignore lint/correctness/useExhaustiveDependencies: total is the trigger.
	useEffect(() => {
		tracker.current?.check()
	}, [total])
	return row
}

/** The words selected in the pane, counted once the selection has been stable (watch.ts). */
function useSelectedWords(stores: Stores, pane: EditorPane | null): number | null {
	const [count, setCount] = useState<number | null>(null)
	useEffect(() => {
		if (!pane) return
		const stop = watchSelection(pane, (sel) => selectionWords(sel, stores), setCount)
		return () => {
			stop()
			setCount(null)
		}
	}, [stores, pane])
	return count
}

export function TargetsView({ project, pane }: { project: Stores; pane: EditorPane | null }) {
	const { store, storage } = project
	const targetWords = useSyncExternalStore(store.subscribe, () => store.meta().targetWords)
	const targetDaily = useSyncExternalStore(store.subscribe, () => store.meta().targetDaily)
	const narrow = useNarrow()
	const [dialogOpen, setDialogOpen] = useState(false)
	const [used, setUsed] = useState(false)
	const total = useThrottledTotal(store)
	const row = useTodayRow(storage, targetDaily !== null || dialogOpen, total)
	const today = row ? todayWords(total, row) : null
	const selected = useSelectedWords(project, pane)

	const [announcement, setAnnouncement] = useState('')
	const announcer = useRef(createAnnouncer())
	const primed = useRef(false)
	useEffect(() => {
		const check = () => {
			const message = announcer.current.next({
				total,
				targetWords,
				today,
				targetDaily,
				day: row?.day ?? null,
			})
			if (message) setAnnouncement(message)
		}
		// The state at opening is the baseline at once, so that a target crossed within the first
		// settle time is still announced.
		if (!primed.current) {
			primed.current = true
			check()
			return
		}
		const timer = setTimeout(check, SETTLE_MS)
		return () => clearTimeout(timer)
	}, [total, targetWords, today, targetDaily, row])
	// Cleared on its own clock, so that a later change cannot leave it in the region, where the
	// next day's same text would not be read.
	useEffect(() => {
		if (announcement === '') return
		const timer = setTimeout(() => setAnnouncement(''), ANNOUNCE_MS)
		return () => clearTimeout(timer)
	}, [announcement])

	const openDialog = () => {
		setUsed(true)
		setDialogOpen(true)
	}

	let main: string
	// On a phone the selection shows as a highlighted number, as narrow as the total it replaces,
	// so that the top bar does not grow a row while selecting; the words are read out.
	if (selected !== null) main = narrow ? formatCount(selected) : selectedText(selected)
	else if (narrow || targetWords === null) main = narrow ? formatCount(total) : wordsText(total)
	else main = t('targets.progress', { count: formatCount(total), target: formatCount(targetWords) })
	const phoneSelection = narrow && selected !== null
	const showToday = !narrow && selected === null && targetDaily !== null && today !== null
	const manuscriptReached = targetWords !== null && total >= targetWords
	const dailyReached = targetDaily !== null && today !== null && today >= targetDaily

	return (
		<div className="fj-targets">
			<button
				type="button"
				className="fj-targets__button"
				aria-haspopup="dialog"
				title={t('targets.title')}
				onClick={openDialog}
				onPointerEnter={() => void loadDialog()}
				onFocus={() => void loadDialog()}
			>
				<span className="fj-targets__hidden">{t('targets.title')}: </span>
				{phoneSelection ? (
					<span className="fj-targets__hidden">{selectedText(selected)}</span>
				) : null}
				<span
					className={`fj-targets__count${phoneSelection ? ' fj-targets__count--selection' : ''}`}
					aria-hidden={phoneSelection ? 'true' : undefined}
				>
					{main}
					{selected === null && manuscriptReached ? (
						<span className="fj-targets__check" aria-hidden="true">
							{' ✓'}
						</span>
					) : null}
				</span>
				{showToday ? <span className="fj-targets__hidden">, </span> : null}
				{showToday ? (
					<span className={`fj-targets__today${dailyReached ? ' fj-targets__today--reached' : ''}`}>
						{t('targets.today', {
							count: formatCount(today),
							target: formatCount(targetDaily),
						})}
						{dailyReached ? (
							<span className="fj-targets__check" aria-hidden="true">
								{' ✓'}
							</span>
						) : null}
					</span>
				) : null}
			</button>
			{targetWords !== null || targetDaily !== null ? (
				<div className="fj-targets__bars">
					{targetWords !== null ? (
						<Bar
							label={t('targets.bar.manuscript')}
							count={total}
							target={targetWords}
							valueText={t('targets.value', {
								count: formatCount(total),
								target: formatCount(targetWords),
							})}
						/>
					) : null}
					{targetDaily !== null && today !== null ? (
						<Bar
							label={t('targets.bar.daily')}
							count={today}
							target={targetDaily}
							valueText={t('targets.value.daily', {
								count: formatCount(today),
								target: formatCount(targetDaily),
							})}
						/>
					) : null}
				</div>
			) : null}
			<div className="fj-targets__hidden" aria-live="polite">
				{announcement}
			</div>
			{used ? (
				<Suspense fallback={null}>
					<TargetsDialog
						open={dialogOpen}
						onClose={() => setDialogOpen(false)}
						store={store}
						total={total}
						today={today}
					/>
				</Suspense>
			) : null}
		</div>
	)
}

function Bar({
	label,
	count,
	target,
	valueText,
}: {
	label: string
	count: number
	target: number
	valueText: string
}) {
	const reached = count >= target
	return (
		<div
			className={`fj-targets__bar${reached ? ' fj-targets__bar--reached' : ''}`}
			role="progressbar"
			aria-label={label}
			aria-valuemin={0}
			aria-valuemax={target}
			aria-valuenow={Math.min(target, Math.max(0, count))}
			aria-valuetext={valueText}
		>
			<div
				className="fj-targets__fill"
				style={{ transform: `scaleX(${fraction(count, target)})` }}
			/>
		</div>
	)
}
