import { expect, test } from 'bun:test'
import { currentPanel, openPanel, subscribePanel } from './panels'
import { currentToasts, dismissToast, showToast, subscribeToasts } from './toasts'

test('one panel is open at a time, and subscribers hear each change once', () => {
	const heard: (string | null)[] = []
	const off = subscribePanel((name) => heard.push(name))
	openPanel('search')
	openPanel('search')
	openPanel('snapshots')
	expect(currentPanel()).toBe('snapshots')
	openPanel(null)
	off()
	openPanel('search')
	expect(heard).toEqual(['search', 'snapshots', null])
	openPanel(null)
})

test('toasts are queued, dismissed, and expire', async () => {
	let changes = 0
	const off = subscribeToasts(() => changes++)
	const a = showToast('Saved', 0)
	showToast('Exported', 10)
	expect(currentToasts().map((item) => item.message)).toEqual(['Saved', 'Exported'])
	dismissToast(a)
	await Bun.sleep(30)
	expect(currentToasts()).toEqual([])
	expect(changes).toBe(4)
	off()
})
