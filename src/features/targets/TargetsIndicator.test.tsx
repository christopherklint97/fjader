// The indicator's announcements in a happy-dom window, on fake timers (docs/specs/12-word-targets.md,
// "Accessibility"): a split or a merge that briefly counts text twice announces nothing, and the
// daily target reached on a second day is announced again.
import { afterAll, beforeAll, expect, jest, mock, setSystemTime, test } from 'bun:test'
import type { Root } from 'react-dom/client'
import { installTestDom, removeTestDom } from '../../editor/test-dom'
import type { ProjectMeta } from '../../model/types'
import { localDay } from '../../storage/worker/env'

mock.module('./targets.css', () => ({}))

let act: (fn: () => void | Promise<void>) => Promise<void>
let createRoot: typeof import('react-dom/client').createRoot
let TargetsView: typeof import('./TargetsIndicator').TargetsView

const globals = globalThis as Record<string, unknown>

beforeAll(async () => {
	installTestDom()
	globals.IS_REACT_ACT_ENVIRONMENT = true
	act = (await import('react')).act as typeof act
	createRoot = (await import('react-dom/client')).createRoot
	;({ TargetsView } = await import('./TargetsIndicator'))
})

afterAll(() => {
	delete globals.IS_REACT_ACT_ENVIRONMENT
	removeTestDom()
})

/** A project of one number: its total, the targets, and storage's day start. */
function fakeProject(meta: Partial<ProjectMeta>, startWords: () => number) {
	let total = 90
	const listeners = new Set<() => void>()
	const store = {
		subscribe(listener: () => void) {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},
		meta: () => ({ targetWords: null, targetDaily: null, ...meta }) as ProjectMeta,
		totalWords: () => total,
	}
	const storage = {
		wordsToday: async () => ({
			day: localDay(Date.now()),
			startWords: startWords(),
			endWords: total,
		}),
	}
	const project = { store, storage, scenes: {}, profile: {} } as unknown as Parameters<
		typeof TargetsView
	>[0]['project']
	return {
		project,
		setTotal(n: number) {
			total = n
			for (const listener of listeners) listener()
		},
	}
}

async function mount(project: Parameters<typeof TargetsView>[0]['project']) {
	const host = document.createElement('div')
	document.body.append(host)
	let root!: Root
	await act(async () => {
		root = createRoot(host)
		root.render(<TargetsView project={project} pane={null} />)
		await Promise.resolve()
	})
	const live = () => host.querySelector('[aria-live="polite"]')?.textContent ?? ''
	return { root, live }
}

/** Moves the fake clock on, letting React and storage's promises run between steps. */
async function wait(ms: number) {
	for (let left = ms; left > 0; left -= 50) {
		await act(async () => {
			jest.advanceTimersByTime(Math.min(50, left))
			await Promise.resolve()
		})
	}
}

test('a merge near the manuscript target, briefly counting the moved text twice, announces nothing', async () => {
	jest.useFakeTimers()
	try {
		const { project, setTotal } = fakeProject({ targetWords: 100 }, () => 0)
		const { root, live } = await mount(project)
		await wait(2000)
		// The merge: 90 -> 130 (both scenes hold the text) -> 90 within a moment.
		await act(() => setTotal(130))
		await wait(300)
		await act(() => setTotal(90))
		await wait(3000)
		expect(live()).toBe('')
		// Really reaching it is announced once the count has settled, and cleared later.
		await act(() => setTotal(100))
		await wait(2000)
		expect(live()).toBe('Manuscript target reached: 100 words.')
		await wait(7000)
		expect(live()).toBe('')
		await act(() => root.unmount())
	} finally {
		jest.useRealTimers()
	}
})

test('the daily target reached again on the next day is announced again, though typing went on', async () => {
	jest.useFakeTimers()
	const day1 = new Date(2026, 5, 1, 20, 0)
	setSystemTime(day1)
	let start = 90
	try {
		const { project, setTotal } = fakeProject({ targetDaily: 10 }, () => start)
		const { root, live } = await mount(project)
		await wait(2000)
		await act(() => setTotal(95))
		await wait(2000)
		await act(() => setTotal(100))
		await wait(2000)
		expect(live()).toBe('Daily target reached: 10 words today.')
		// Typing on, every few seconds: the announcement still leaves the region.
		for (let n = 101; n <= 106; n++) {
			await act(() => setTotal(n))
			await wait(2000)
		}
		expect(live()).toBe('')

		// The next morning the day starts at 106; ten more words reach the target again.
		setSystemTime(new Date(2026, 5, 2, 8, 0))
		start = 106
		await wait(61_000)
		await act(() => setTotal(110))
		await wait(2000)
		expect(live()).toBe('')
		await act(() => setTotal(116))
		await wait(2000)
		expect(live()).toBe('Daily target reached: 10 words today.')
		await act(() => root.unmount())
	} finally {
		setSystemTime()
		jest.useRealTimers()
	}
})
