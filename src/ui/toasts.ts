// The toast queue, outside React so that any module can show a message.

export interface ToastItem {
	id: number
	message: string
}

let items: readonly ToastItem[] = []
let nextId = 1
const listeners = new Set<() => void>()

function set(next: readonly ToastItem[]): void {
	items = next
	for (const listener of listeners) listener()
}

/** Shows a message, announced to screen readers, for timeoutMs (0: until dismissed). */
export function showToast(message: string, timeoutMs = 5000): number {
	const id = nextId++
	set([...items, { id, message }])
	if (timeoutMs > 0) setTimeout(() => dismissToast(id), timeoutMs)
	return id
}

export function dismissToast(id: number): void {
	if (items.some((item) => item.id === id)) set(items.filter((item) => item.id !== id))
}

export function currentToasts(): readonly ToastItem[] {
	return items
}

export function subscribeToasts(fn: () => void): () => void {
	listeners.add(fn)
	return () => {
		listeners.delete(fn)
	}
}
