// A bottom sheet: the dialog of Dialog.tsx attached to the bottom edge. Narrow screens show the
// sidebar and side panels this way (architecture.md section 15).
import { Dialog, type DialogProps } from './Dialog'

export type SheetProps = DialogProps

export function Sheet({ className, ...props }: SheetProps) {
	return <Dialog {...props} className={['fj-sheet', className].filter(Boolean).join(' ')} />
}
