// Quick open (docs/specs/10-navigation.md): a field over the text that goes to a scene or folder.
// The combobox and list box pattern of WAI-ARIA: focus stays in the field, the active result is
// named by aria-activedescendant, and Up, Down and Enter work from the field.
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import { t } from '../../i18n'
import { useProject } from '../../project'
import { Dialog } from '../../ui/Dialog'
import { collectItems, type QuickOpenItem, resultsFor } from './items'
import { recentScenes } from './recent'

export function QuickOpen({ open, onClose }: { open: boolean; onClose: () => void }) {
	const project = useProject()
	const { navigator } = project
	const base = useId()
	const listId = `${base}-list`
	const optionId = (i: number) => `${base}-option-${i}`
	const [query, setQuery] = useState('')
	const [active, setActive] = useState(0)
	// Where to go once the dialog has closed (see Dialog's onClosed).
	const chosen = useRef<QuickOpenItem | null>(null)

	// The list is built when quick open opens: the tree does not change while it is over the text.
	const items = useMemo(() => (open ? collectItems(project) : []), [open, project])
	const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])
	const results = useMemo(
		() => (open ? resultsFor(query, items, byId, recentScenes(navigator).list()) : []),
		[open, query, items, byId, navigator],
	)

	useEffect(() => {
		if (!open) return
		setQuery('')
		setActive(0)
		chosen.current = null
	}, [open])

	useEffect(() => {
		if (open) document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' })
	})

	function choose(item: QuickOpenItem | undefined) {
		if (!item) return
		chosen.current = item
		onClose()
	}

	function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.nativeEvent.isComposing) return
		const last = results.length - 1
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault()
			if (last < 0) return
			const step = event.key === 'ArrowDown' ? 1 : -1
			setActive((i) => (i + step + results.length) % results.length)
		} else if (event.key === 'Enter') {
			event.preventDefault()
			choose(results[active])
		} else if (event.key === 'Home' && event.ctrlKey) {
			event.preventDefault()
			setActive(0)
		} else if (event.key === 'End' && event.ctrlKey) {
			event.preventDefault()
			setActive(Math.max(0, last))
		}
	}

	const empty = query.trim() === ''
	const count =
		results.length === 1 ? t('quickOpen.countOne') : t('quickOpen.count', { n: results.length })

	return (
		<Dialog
			open={open}
			onClose={onClose}
			title={t('quickOpen.title')}
			className="fj-quickopen"
			onClosed={() => {
				// After the close: the browser has put the focus back where it was, and the editor
				// takes it from there. One task later than choosing, far inside the 16 ms allowed.
				const item = chosen.current
				chosen.current = null
				if (item) navigator.goTo(item.target, { focus: true })
			}}
		>
			<input
				type="text"
				role="combobox"
				className="fj-input fj-quickopen__field"
				aria-label={t('quickOpen.label')}
				aria-autocomplete="list"
				aria-expanded={results.length > 0}
				aria-controls={listId}
				aria-activedescendant={results.length > 0 ? optionId(active) : undefined}
				placeholder={t('quickOpen.placeholder')}
				autoComplete="off"
				autoCorrect="off"
				autoCapitalize="off"
				spellCheck={false}
				enterKeyHint="go"
				value={query}
				data-autofocus
				onChange={(event) => {
					setQuery(event.target.value)
					setActive(0)
				}}
				onKeyDown={onKeyDown}
			/>
			<div className="fj-visually-hidden" role="status">
				{empty && results.length === 0 ? '' : count}
			</div>
			{empty && results.length > 0 ? (
				<p className="fj-quickopen__heading">{t('quickOpen.recent')}</p>
			) : null}
			{results.length === 0 ? (
				<p className="fj-quickopen__none">{t(empty ? 'quickOpen.noRecent' : 'quickOpen.none')}</p>
			) : null}
			<div
				id={listId}
				role="listbox"
				className="fj-quickopen__list"
				aria-label={empty ? t('quickOpen.recent') : t('quickOpen.title')}
				hidden={results.length === 0}
			>
				{results.map((item, i) => (
					// biome-ignore lint/a11y/useKeyWithClickEvents: the options are not focusable; the field above handles Up, Down and Enter (combobox pattern).
					<div
						key={item.id}
						id={optionId(i)}
						role="option"
						tabIndex={-1}
						aria-selected={i === active}
						className="fj-quickopen__option"
						// Keeps the focus in the field while the pointer chooses.
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => choose(item)}
					>
						<span className="fj-quickopen__title">{item.title}</span>
						<span className="fj-quickopen__meta">
							{[item.path, item.detail].filter(Boolean).join(' · ')}
						</span>
					</div>
				))}
			</div>
		</Dialog>
	)
}
