// A menu of actions behind a button, on the popover attribute (architecture.md section 14): the
// browser closes it on Escape and on a click outside, and returns focus to the button. It opens
// below the button, kept inside the viewport, and moves focus to its first item. Activating a
// MenuItem closes it.
import { type ReactNode, useId, useRef, useState } from 'react'

export interface MenuProps {
	/** The button's accessible name. */
	label: string
	/** What the button shows; the label when omitted. */
	button?: ReactNode
	buttonClassName?: string
	/** Called when the menu opens or closes (to load what it lists when it opens). */
	onOpenChange?: (open: boolean) => void
	children: ReactNode
}

const MARGIN = 8

export function Menu({ label, button, buttonClassName, onOpenChange, children }: MenuProps) {
	const id = useId()
	const buttonRef = useRef<HTMLButtonElement>(null)
	const menuRef = useRef<HTMLDivElement>(null)
	const [expanded, setExpanded] = useState(false)

	function place() {
		const anchor = buttonRef.current?.getBoundingClientRect()
		const menu = menuRef.current
		if (!anchor || !menu) return
		const width = menu.offsetWidth
		const height = menu.offsetHeight
		const left = Math.max(
			MARGIN,
			Math.min(anchor.right - width, window.innerWidth - width - MARGIN),
		)
		const below = anchor.bottom + 4
		const top =
			below + height + MARGIN > window.innerHeight
				? Math.max(MARGIN, anchor.top - height - 4)
				: below
		menu.style.left = `${left}px`
		menu.style.top = `${top}px`
	}

	return (
		<>
			<button
				ref={buttonRef}
				type="button"
				className={buttonClassName ?? 'fj-button'}
				popoverTarget={id}
				aria-label={button ? label : undefined}
				aria-expanded={expanded}
			>
				{button ?? label}
			</button>
			<div
				ref={menuRef}
				id={id}
				popover="auto"
				className="fj-menu"
				onToggle={(event) => {
					const opened = (event.nativeEvent as ToggleEvent).newState === 'open'
					setExpanded(opened)
					onOpenChange?.(opened)
					if (!opened) return
					place()
					menuRef.current?.querySelector<HTMLElement>('button, a[href], input')?.focus()
				}}
			>
				{children}
			</div>
		</>
	)
}

/** An item of a Menu. */
export function MenuItem({
	onSelect,
	children,
	danger,
}: {
	onSelect: () => void
	children: ReactNode
	danger?: boolean
}) {
	return (
		<button
			type="button"
			className={danger ? 'fj-menu__item fj-menu__item--danger' : 'fj-menu__item'}
			onClick={(event) => {
				event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()
				onSelect()
			}}
		>
			{children}
		</button>
	)
}
