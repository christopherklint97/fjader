// The panel rendered over the memory project in a happy-dom window: rows, selection, rename,
// keyboard moves and creation (docs/specs/06-tree-structure.md, criteria 2, 9 and 11). Dragging
// and the sheet need a browser: tests/e2e/tree.e2e.ts.
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import type { ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { installTestDom, removeTestDom, testWindow } from '../../editor/test-dom'

mock.module('./tree.css', () => ({}))

let act: (fn: () => Promise<void>) => Promise<void>
let createRoot: typeof import('react-dom/client').createRoot
let ProjectContext: typeof import('../../project').ProjectContext
let memoryProject: typeof import('../../project/test-helpers').memoryProject
let tick: typeof import('../../project/test-helpers').tick
let TreePanel: () => ReactNode

const globals = globalThis as Record<string, unknown>

beforeAll(async () => {
	installTestDom()
	globals.IS_REACT_ACT_ENVIRONMENT = true
	// react-dom reads the DOM when it loads: after the window is installed.
	act = (await import('react')).act as typeof act
	createRoot = (await import('react-dom/client')).createRoot
	;({ ProjectContext } = await import('../../project'))
	;({ memoryProject, tick } = await import('../../project/test-helpers'))
	;({ TreePanel } = await import('./TreePanel'))
})

const roots: Root[] = []

afterAll(async () => {
	// Unmounting stops the panel's timers, which would otherwise fire without a DOM.
	await act(async () => {
		for (const root of roots) root.unmount()
	})
	delete globals.IS_REACT_ACT_ENVIRONMENT
	removeTestDom()
})

async function mount(caretIn: 'first' | 'a1' = 'first') {
	const setup = await memoryProject({ title: 'Tree' })
	const { project, first } = setup
	const store = project.store
	// first, A[a1, a2], B[]
	const a = await store.createFolder(null, first, 'Part A')
	const a1 = await store.createScene(a.id, null, { title: 'One' })
	const a2 = await store.createScene(a.id, a1.id, { title: 'Two' })
	const b = await store.createFolder(null, a.id, 'Part B')
	project.navigator.report('test', { sceneId: caretIn === 'a1' ? a1.id : first, offset: 0 })
	localStorage.clear()
	const host = document.createElement('div')
	document.body.append(host)
	let root!: Root
	await act(async () => {
		root = createRoot(host)
		roots.push(root)
		root.render(
			<ProjectContext.Provider value={project}>
				<TreePanel />
			</ProjectContext.Provider>,
		)
	})
	const rows = () => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
	const names = () => rows().map((r) => r.querySelector('.fj-tree__title')?.textContent)
	const row = (title: string) => {
		const found = rows().find((r) => r.querySelector('.fj-tree__title')?.textContent === title)
		if (!found) throw new Error(`no row ${title}: ${names().join(', ')}`)
		return found
	}
	const key = async (el: HTMLElement, init: Record<string, unknown>) => {
		await act(async () => {
			el.dispatchEvent(
				new testWindow.KeyboardEvent('keydown', {
					bubbles: true,
					cancelable: true,
					...init,
				}) as unknown as Event,
			)
			await tick(2)
		})
	}
	const click = async (el: HTMLElement) => {
		await act(async () => {
			el.dispatchEvent(
				new testWindow.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event,
			)
			await tick(2)
		})
	}
	return { project, store, first, a, a1, a2, b, host, root, rows, names, row, key, click }
}

describe('TreePanel', () => {
	let ctx: Awaited<ReturnType<typeof mount>>
	beforeAll(async () => {
		ctx = await mount()
	})

	test('a tree opened for the first time shows the folder that holds the caret', async () => {
		const other = await mount('a1')
		expect(other.names()).toEqual(['Untitled scene', 'Part A', 'One', 'Two', 'Part B'])
		expect(other.row('One').getAttribute('aria-selected')).toBe('true')
		expect(other.row('Part A').getAttribute('aria-expanded')).toBe('true')
		expect(other.row('Part B').getAttribute('aria-expanded')).toBe('false')
	})

	test('shows folders and scenes with the tree attributes; only the caret folder is open', () => {
		// The caret is in the first scene, so both folders start collapsed.
		expect(ctx.names()).toEqual(['Untitled scene', 'Part A', 'Part B'])
		const tree = ctx.host.querySelector('[role="tree"]')
		expect(tree?.getAttribute('aria-label')).toBe('Scenes and folders')
		const folder = ctx.row('Part A')
		expect(folder.getAttribute('aria-level')).toBe('1')
		expect(folder.getAttribute('aria-expanded')).toBe('false')
		expect(folder.getAttribute('aria-posinset')).toBe('2')
		expect(folder.getAttribute('aria-setsize')).toBe('3')
		expect(folder.getAttribute('aria-labelledby')).toBeTruthy()
		expect(ctx.row('Untitled scene').getAttribute('aria-selected')).toBe('true')
		// One tab stop.
		expect(ctx.rows().filter((r) => r.tabIndex === 0)).toHaveLength(1)
	})

	test('choosing a folder expands it and moves to its first scene', async () => {
		await ctx.click(ctx.row('Part A'))
		expect(ctx.names()).toEqual(['Untitled scene', 'Part A', 'One', 'Two', 'Part B'])
		expect(ctx.project.navigator.current()).toEqual({ sceneId: ctx.a1.id, offset: 0 })
		expect(ctx.row('One').getAttribute('aria-selected')).toBe('true')
		expect(ctx.row('Two').getAttribute('aria-level')).toBe('2')
		expect(
			JSON.parse(
				localStorage.getItem(`fjader.tree.${ctx.project.store.meta().projectId}`) ?? 'null',
			),
		).toEqual([ctx.b.id])
	})

	test('9: Enter commits a rename and Escape restores the old title', async () => {
		const target = ctx.row('Two')
		await ctx.key(target, { key: 'F2' })
		const input = ctx.host.querySelector<HTMLInputElement>('.fj-tree__rename')
		expect(input?.value).toBe('Two')
		if (!input) throw new Error('no input')
		input.value = 'Zwei'
		await ctx.key(input, { key: 'Escape' })
		expect(ctx.host.querySelector('.fj-tree__rename')).toBeNull()
		expect(ctx.store.node(ctx.a2.id)?.title).toBe('Two')

		await ctx.key(ctx.row('Two'), { key: 'F2' })
		const again = ctx.host.querySelector<HTMLInputElement>('.fj-tree__rename')
		if (!again) throw new Error('no input')
		again.value = 'Zwei'
		await ctx.key(again, { key: 'Enter' })
		expect(ctx.store.node(ctx.a2.id)?.title).toBe('Zwei')
		expect(ctx.names()).toContain('Zwei')
	})

	test('2: Alt+arrows move the row among its siblings, in and out, and announce it', async () => {
		const live = () => ctx.host.querySelector('.fj-tree__live')?.textContent
		await ctx.key(ctx.row('Zwei'), { key: 'ArrowUp', altKey: true })
		expect(ctx.store.children(ctx.a.id).map((n) => n.title)).toEqual(['Zwei', 'One'])
		expect(live()).toBe('Moved to Part A, position 1')
		await ctx.key(ctx.row('Zwei'), { key: 'ArrowDown', altKey: true })
		expect(ctx.store.children(ctx.a.id).map((n) => n.title)).toEqual(['One', 'Zwei'])
		await ctx.key(ctx.row('Zwei'), { key: 'ArrowLeft', altKey: true })
		expect(ctx.store.node(ctx.a2.id)?.parentId).toBeNull()
		expect(ctx.store.children(null).map((n) => n.title)).toEqual(['', 'Part A', 'Zwei', 'Part B'])
		expect(live()).toBe('Moved to the top level, position 3')
		// Into the folder above it: Part A is two rows up; the node above is Part A at level 1.
		await ctx.key(ctx.row('Zwei'), { key: 'ArrowRight', altKey: true })
		expect(ctx.store.node(ctx.a2.id)?.parentId).toBe(ctx.a.id)
		expect(live()).toBe('Moved to Part A, position 2')
		// The first row of a folder cannot move up.
		await ctx.key(ctx.row('One'), { key: 'ArrowUp', altKey: true })
		expect(live()).toContain('cannot move there')
	})

	test('arrow keys move focus and expand and collapse; typing a letter jumps to a title', async () => {
		const partA = ctx.row('Part A')
		await ctx.key(partA, { key: 'ArrowLeft' })
		expect(ctx.row('Part A').getAttribute('aria-expanded')).toBe('false')
		await ctx.key(ctx.row('Part A'), { key: 'ArrowRight' })
		expect(ctx.row('Part A').getAttribute('aria-expanded')).toBe('true')
		await ctx.key(ctx.row('Part A'), { key: 'ArrowDown' })
		expect(document.activeElement).toBe(ctx.row('One'))
		await ctx.key(ctx.row('One'), { key: 'ArrowLeft' })
		expect(document.activeElement).toBe(ctx.row('Part A'))
		await ctx.key(ctx.row('Part A'), { key: 'p' })
		expect(document.activeElement).toBe(ctx.row('Part B'))
		await ctx.key(ctx.row('Part B'), { key: 'Home' })
		expect(document.activeElement as unknown).toBe(ctx.rows()[0])
		await ctx.key(ctx.rows()[0] as HTMLElement, { key: 'End' })
		expect(document.activeElement as unknown).toBe(ctx.rows().at(-1))
	})

	test('11: New scene inside the selected folder, with its title editable at once', async () => {
		await ctx.click(ctx.row('Part B'))
		const button = [...ctx.host.querySelectorAll('button')].find(
			(b) => b.textContent === 'New scene',
		)
		if (!button) throw new Error('no button')
		await click(button)
		const input = ctx.host.querySelector<HTMLInputElement>('.fj-tree__rename')
		expect(input).not.toBeNull()
		expect(ctx.store.children(ctx.b.id)).toHaveLength(1)
		if (!input) return
		input.value = 'Fresh'
		await ctx.key(input, { key: 'Enter' })
		expect(ctx.store.children(ctx.b.id).map((n) => n.title)).toEqual(['Fresh'])
		expect(ctx.project.navigator.current()?.sceneId).toBe(ctx.store.children(ctx.b.id)[0]?.id)
		expect(ctx.row('Fresh').getAttribute('aria-level')).toBe('2')
	})

	test('Delete moves a row to the Trash and the footer counts it', async () => {
		await ctx.key(ctx.row('Fresh'), { key: 'Delete' })
		expect(ctx.names()).not.toContain('Fresh')
		expect(ctx.host.querySelector('.fj-tree__foot')?.textContent).toContain('Trash (1)')
	})
})

async function click(el: HTMLElement) {
	await act(async () => {
		el.dispatchEvent(
			new testWindow.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event,
		)
		await tick(2)
	})
}
