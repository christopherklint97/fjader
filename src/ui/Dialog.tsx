// A modal dialog on the native <dialog> element, so that focus trapping, the backdrop and
// Escape are the browser's (architecture.md section 14). Focus moves into the dialog when it
// opens (to the element marked data-autofocus, if any) and returns to where it was when it closes.
import { type ReactNode, useEffect, useId, useRef } from 'react'
import { t } from '../i18n'

export interface DialogProps {
	open: boolean
	/** Called when the writer closes the dialog (Escape or the close button). */
	onClose: () => void
	title: string
	children: ReactNode
	className?: string
	/** While true, Escape and the close button do nothing (a write that must not be cut off). */
	locked?: boolean
	/** Called after the dialog has closed, by any route, once focus has gone back to where it was.
	 * Quick open goes somewhere from here, so that the focus it gives the editor is not taken
	 * back by the dialog closing. */
	onClosed?: () => void
}

export function Dialog({
	open,
	onClose,
	title,
	children,
	className,
	locked,
	onClosed,
}: DialogProps) {
	const ref = useRef<HTMLDialogElement>(null)
	const returnFocusTo = useRef<HTMLElement | null>(null)
	const titleId = useId()

	useEffect(() => {
		const dialog = ref.current
		if (!dialog) return
		if (open && !dialog.open) {
			returnFocusTo.current =
				document.activeElement instanceof HTMLElement ? document.activeElement : null
			dialog.showModal()
			// React does not render the autofocus attribute; an element marked data-autofocus
			// takes the focus the dialog would give its first focusable element.
			dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus()
		} else if (!open && dialog.open) {
			dialog.close()
		}
	}, [open])

	// Closing by unmounting still returns focus.
	useEffect(() => () => returnFocusTo.current?.focus(), [])

	return (
		<dialog
			ref={ref}
			className={['fj-dialog', className].filter(Boolean).join(' ')}
			aria-labelledby={titleId}
			// React runs a dialog's onClose and onCancel for the dialogs inside it too: a dialog
			// opened from within another one (a confirmation) must not close the outer one.
			onCancel={(event) => {
				if (event.target === event.currentTarget && locked) event.preventDefault()
			}}
			onClose={(event) => {
				if (event.target !== event.currentTarget) return
				returnFocusTo.current?.focus()
				returnFocusTo.current = null
				if (open) onClose()
				onClosed?.()
			}}
		>
			<header className="fj-dialog__header">
				<h2 id={titleId} className="fj-dialog__title">
					{title}
				</h2>
				<button
					type="button"
					className="fj-button"
					disabled={locked}
					onClick={() => ref.current?.close()}
				>
					{t('dialog.close')}
				</button>
			</header>
			<div className="fj-dialog__body">{children}</div>
		</dialog>
	)
}
