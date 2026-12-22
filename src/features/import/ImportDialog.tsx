// The import dialog: reads the file, shows the preview of chapters and scenes with the controls
// to correct the split, and creates the project or adds to the open one
// (docs/specs/15-import.md, "User-visible behaviour").
import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '../../i18n'
import type { ProjectId } from '../../model/types'
import type { Project } from '../../project/types'
import { Dialog } from '../../ui/Dialog'
import { showToast } from '../../ui/toasts'
import { blockText, type ImportBlock, type ImportWarning } from './blocks'
import { addToProject, createFromOutline } from './create'
import './import.css'
import { MAX_IMPORT_BYTES, readFile } from './read'
import { type Outline, split, wordsIn } from './split'

export type ImportMode = { kind: 'new' } | { kind: 'add'; project: Project }

type Reading =
	| { phase: 'reading' }
	| { phase: 'ready'; blocks: ImportBlock[]; warnings: ImportWarning[] }
	| { phase: 'failed'; message: string }

const numbers = new Intl.NumberFormat()

const nextPaint = () =>
	new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

function describeError(error: unknown): string {
	const code = (error as { code?: string } | null)?.code
	const message = error instanceof Error ? error.message : String(error)
	switch (code) {
		case 'tooLarge':
			return t('import.error.tooLarge', { size: MAX_IMPORT_BYTES / 2 ** 20 })
		case 'unsupported':
			return t('import.error.unsupported')
		case 'notDocx':
			return t('import.error.notDocx')
		case 'bomb':
			return t('import.error.bomb')
		case 'unreadable':
			return t('import.error.unreadable', { message })
		default:
			return t('import.failed', { message })
	}
}

const plural = (
	n: number,
	one: 'import.chapter' | 'import.scene' | 'import.word',
	many: 'import.chapters' | 'import.scenes' | 'import.words',
) => (n === 1 ? t(one) : t(many, { count: numbers.format(n) }))

/** "24 chapters, 61 scenes, 88,400 words". */
export function summaryOf(outline: Outline): string {
	const scenes = outline.chapters.reduce((n, c) => n + c.scenes.length, 0)
	const words = outline.chapters.reduce(
		(n, c) => n + c.scenes.reduce((m, s) => m + wordsIn(s.blocks), 0),
		0,
	)
	return [
		...(outline.flat ? [] : [plural(outline.chapters.length, 'import.chapter', 'import.chapters')]),
		plural(scenes, 'import.scene', 'import.scenes'),
		plural(words, 'import.word', 'import.words'),
	].join(', ')
}

/** The first words of some blocks. */
function firstWords(blocks: ImportBlock[], count = 8): string {
	const words: string[] = []
	for (const block of blocks) {
		for (const word of blockText(block).split(/\s+/)) {
			if (word) words.push(word)
			if (words.length > count) return `${words.slice(0, count).join(' ')}…`
		}
	}
	return words.join(' ')
}

function Item({
	title,
	blocks,
	merge,
}: {
	title: string
	blocks: ImportBlock[]
	merge?: { item: string; previous: string; onMerge: () => void } | undefined
}) {
	return (
		<div className="fj-import__item">
			<span className="fj-import__title">{title}</span>
			<span className="fj-import__words">
				{plural(wordsIn(blocks), 'import.word', 'import.words')}
			</span>
			<span className="fj-import__first">{firstWords(blocks)}</span>
			{merge ? (
				<button type="button" className="fj-button fj-button--quiet" onClick={merge.onMerge}>
					{t('import.merge')}
					<span className="fj-import__hidden">
						{t('import.mergeInto', { item: merge.item, previous: merge.previous })}
					</span>
				</button>
			) : null}
		</div>
	)
}

function Preview({ outline, onMerge }: { outline: Outline; onMerge: (boundary: number) => void }) {
	const sceneName = (title: string, n: number) => title || t('import.sceneName', { n })
	const scenes = (chapter: Outline['chapters'][number], label?: string) => {
		// In the merge buttons' names, a scene is told apart by its chapter.
		const where = (name: string) => (label || !chapter.title ? name : `${name} (${chapter.title})`)
		return (
			<ul className="fj-import__list" aria-label={label}>
				{chapter.scenes.map((scene, j) => {
					const previous = chapter.scenes[j - 1]
					return (
						<li key={scene.boundary ?? 'first'}>
							<Item
								title={sceneName(scene.title, j + 1)}
								blocks={scene.blocks}
								merge={
									scene.boundary !== undefined && previous
										? {
												item: where(sceneName(scene.title, j + 1)),
												previous: where(sceneName(previous.title, j)),
												onMerge: () => onMerge(scene.boundary as number),
											}
										: undefined
								}
							/>
						</li>
					)
				})}
			</ul>
		)
	}
	if (outline.flat) {
		return outline.chapters[0] ? scenes(outline.chapters[0], t('import.outline')) : null
	}
	return (
		<ul className="fj-import__list" aria-label={t('import.outline')}>
			{outline.chapters.map((chapter, i) => {
				const previous = outline.chapters[i - 1]
				const blocks = chapter.scenes.flatMap((scene) => scene.blocks)
				return (
					<li key={chapter.boundary ?? 'first'}>
						<Item
							title={chapter.title}
							blocks={blocks}
							merge={
								chapter.boundary !== undefined && previous
									? {
											item: chapter.title,
											previous: previous.title,
											onMerge: () => onMerge(chapter.boundary as number),
										}
									: undefined
							}
						/>
						{scenes(chapter)}
					</li>
				)
			})}
		</ul>
	)
}

export function ImportDialog({
	file,
	mode,
	onClose,
	onCreated,
}: {
	file: File
	mode: ImportMode
	onClose: () => void
	onCreated: (id: ProjectId) => void
}) {
	const [reading, setReading] = useState<Reading>({ phase: 'reading' })
	const [sceneBreaks, setSceneBreaks] = useState<'split' | 'keep'>('split')
	const [removed, setRemoved] = useState<ReadonlySet<number>>(new Set())
	const [title, setTitle] = useState(() => file.name.replace(/\.[^.]+$/, ''))
	const [working, setWorking] = useState<{ done: number; total: number } | null>(null)
	const [problem, setProblem] = useState<string | null>(null)
	const abort = useRef<AbortController | null>(null)
	const writing = useRef(false)
	const summary = useRef<HTMLParagraphElement>(null)

	useEffect(() => {
		let live = true
		void (async () => {
			await nextPaint()
			try {
				const result = await readFile(file)
				if (live) setReading({ phase: 'ready', ...result })
			} catch (error) {
				if (live) setReading({ phase: 'failed', message: describeError(error) })
			}
		})()
		return () => {
			live = false
		}
	}, [file])

	// Closing the dialog by any route stops a build that has not started writing.
	useEffect(() => () => abort.current?.abort(new DOMException('cancelled', 'AbortError')), [])

	const outline = useMemo(
		() =>
			reading.phase === 'ready' ? split(reading.blocks, file.name, { sceneBreaks, removed }) : null,
		[reading, file.name, sceneBreaks, removed],
	)
	const scenes = outline?.chapters.reduce((n, c) => n + c.scenes.length, 0) ?? 0

	const [locked, setLocked] = useState(false)

	function close() {
		if (writing.current) return
		abort.current?.abort(new DOMException('cancelled', 'AbortError'))
		onClose()
	}

	function merge(boundary: number) {
		setRemoved((prev) => new Set(prev).add(boundary))
		// The button that was pressed is gone; the summary is announced and holds the focus.
		queueMicrotask(() => summary.current?.focus())
	}

	async function run() {
		if (!outline || working) return
		const controller = new AbortController()
		abort.current = controller
		setProblem(null)
		setWorking({ done: 0, total: scenes })
		const options = {
			signal: controller.signal,
			onProgress: (done: number, total: number) => {
				if (done >= total) {
					writing.current = true
					setLocked(true)
				}
				setWorking({ done, total })
			},
		}
		try {
			if (mode.kind === 'new') {
				const lang = navigator.language?.split('-')[0] || 'en'
				const id = await createFromOutline(title.trim() || file.name, lang, outline, options)
				showToast(t('import.added', { summary: summaryOf(outline) }))
				onCreated(id)
			} else {
				await addToProject(mode.project, outline, options)
				showToast(t('import.added', { summary: summaryOf(outline) }))
				onCreated('')
			}
		} catch (error) {
			if (controller.signal.aborted) return
			setProblem(
				t('import.failed', { message: error instanceof Error ? error.message : String(error) }),
			)
			setWorking(null)
		} finally {
			writing.current = false
			setLocked(false)
			abort.current = null
		}
	}

	const ready = reading.phase === 'ready' && outline !== null
	const warnings = reading.phase === 'ready' ? reading.warnings : []
	return (
		<Dialog
			open
			onClose={close}
			locked={locked}
			title={t('import.title')}
			className="fj-dialog--import"
		>
			<div className="fj-form fj-import">
				{reading.phase === 'reading' ? (
					<>
						<progress aria-label={t('import.progress')} />
						<p role="status">{t('import.reading', { name: file.name })}</p>
					</>
				) : null}
				{reading.phase === 'failed' ? <p role="alert">{reading.message}</p> : null}
				{ready ? (
					<>
						{mode.kind === 'new' ? (
							<label className="fj-field">
								<span className="fj-field__label">{t('import.name')}</span>
								<input
									className="fj-input"
									value={title}
									disabled={working !== null}
									onChange={(e) => setTitle(e.target.value)}
								/>
							</label>
						) : null}
						<fieldset className="fj-import__setting" disabled={working !== null}>
							<legend>{t('import.sceneBreaks')}</legend>
							{(['split', 'keep'] as const).map((value) => (
								<label key={value} className="fj-import__radio">
									<input
										type="radio"
										name="scene-breaks"
										value={value}
										checked={sceneBreaks === value}
										onChange={() => setSceneBreaks(value)}
									/>{' '}
									{t(value === 'split' ? 'import.sceneBreaks.split' : 'import.sceneBreaks.keep')}
								</label>
							))}
						</fieldset>
						{scenes === 0 ? (
							<p role="status">{t('import.empty')}</p>
						) : (
							<p ref={summary} tabIndex={-1} className="fj-import__summary" role="status">
								{summaryOf(outline)}
							</p>
						)}
						{warnings.length > 0 ? (
							<section aria-labelledby="fj-import-warnings">
								<h3 id="fj-import-warnings" className="fj-import__heading">
									{t('import.warnings')}
								</h3>
								<ul className="fj-import__warnings">
									{warnings.map((warning) => (
										<li key={warning.kind}>
											{t(`import.warn.${warning.kind}`, { count: numbers.format(warning.count) })}
										</li>
									))}
								</ul>
							</section>
						) : null}
						<Preview outline={outline} onMerge={merge} />
					</>
				) : null}
				{working ? (
					<>
						<progress
							aria-label={t('import.progress')}
							value={working.total > 0 ? working.done : undefined}
							max={working.total > 0 ? working.total : undefined}
						/>
						<p role="status">{t(mode.kind === 'new' ? 'import.creating' : 'import.adding')}</p>
					</>
				) : null}
				{problem ? <p role="alert">{problem}</p> : null}
				<div className="fj-actions fj-actions--end">
					<button type="button" className="fj-button" onClick={close} disabled={writing.current}>
						{t('import.cancel')}
					</button>
					<button
						type="button"
						className="fj-button fj-button--primary"
						disabled={!ready || scenes === 0 || working !== null}
						onClick={() => void run()}
					>
						{t(mode.kind === 'new' ? 'import.create' : 'import.add')}
					</button>
				</div>
			</div>
		</Dialog>
	)
}
