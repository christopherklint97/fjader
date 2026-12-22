// The edges of cross-scene editing (docs/specs/07-cross-scene-editing.md): the clipboard, keys
// that are not typing, the tree or a scene changing under a selection, input that comes while a
// change waits for its scenes, and changes that fail. Through the editor harness page
// (tests/harness/editor.ts) on the fixture.
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from '../persistent-context'
import { desktop } from '../viewports'
import { usesCommand } from './app'
import {
	frames,
	head,
	jump,
	manuscript,
	openFixture,
	type Pos,
	selection,
	setSelection,
	shortRun,
	textOf,
	textsOf,
} from './cross-scene-helpers'

test.skip(
	!process.env.CI && !existsSync(path.resolve('dist-harness/fixture.fjader')),
	'needs bun run build:harness',
)

/** True while the selection spans scenes. */
const acrossScenes = async (page: Page) => {
	const sel = await selection(page)
	return sel !== null && sel.anchor.sceneId !== sel.head.sceneId
}

const toasts = (page: Page) => page.evaluate(() => window.editor.toasts())

/** Makes every scene load from storage take `ms` longer, as on a slow phone. */
const slowLoads = (page: Page, ms: number) =>
	page.evaluate((ms) => {
		const storage = window.editor.project.storage
		const open = storage.openDocs.bind(storage)
		storage.openDocs = async (ids) => {
			await new Promise((resolve) => setTimeout(resolve, ms))
			return open(ids)
		}
	}, ms)

/** Replaces the system clipboard's writes, so that they fail or never finish. */
const breakClipboard = (page: Page, how: 'reject' | 'hang') =>
	page.evaluate((how) => {
		const clipboard = navigator.clipboard as Partial<Clipboard>
		const write = () =>
			how === 'reject' ? Promise.reject(new Error('denied')) : new Promise<void>(() => {})
		clipboard.write = write
		clipboard.writeText = write
	}, how)

/** A copy or cut event in the focused editor, as the browser sends one. */
const clipboardEvent = (page: Page, type: 'copy' | 'cut') =>
	page.evaluate((type) => {
		const target = document.activeElement ?? document.body
		target.dispatchEvent(
			new ClipboardEvent(type, {
				clipboardData: new DataTransfer(),
				bubbles: true,
				cancelable: true,
			}),
		)
	}, type)

/** Selects from `a` (offset 7) to `c` (offset 5), mounting `a` first; returns the scenes covered
 * and their texts. */
async function selectAcross(page: Page, a: string, c: string) {
	const ids = await manuscript(page)
	const span = ids.slice(ids.indexOf(a), ids.indexOf(c) + 1)
	const before = await textsOf(page, span)
	const sel = { anchor: { sceneId: a, offset: 7 }, head: { sceneId: c, offset: 5 } }
	await jump(page, a, 7)
	await setSelection(page, sel.anchor, sel.head)
	await expect.poll(() => selection(page)).toEqual(sel)
	return { ids, span, before, sel }
}

/** The texts of `span` after its selection (from offset 7 to offset 5) was replaced by `text`. */
const replaced = (before: string[], text: string) =>
	before.map((t, i) =>
		i === 0 ? `${t.slice(0, 7)}${text}` : i === before.length - 1 ? t.slice(5) : '',
	)

/** Lets a change that would wrongly happen happen, before a test checks that it did not. */
const settle = async (page: Page) => {
	await page.waitForTimeout(400)
	await frames(page)
}

test.describe('with a keyboard and a mouse', () => {
	test.use(desktop)

	test('cut and paste inside one scene keep spaces, through the system clipboard', async ({
		page,
		context,
		browserName,
	}) => {
		test.setTimeout(120_000)
		if (browserName === 'chromium') {
			await context.grantPermissions(['clipboard-read', 'clipboard-write'])
		}
		await openFixture(page)
		const mod = (await usesCommand(page)) ? 'Meta' : 'Control'
		const scene = 'scene-8-2'
		const text = await textOf(page, scene)
		// A word with the space after it, inside the first paragraph.
		const match = /\p{L}+ (?=\p{L})/u.exec(text.slice(10)) as RegExpExecArray
		const from = 10 + match.index
		const to = from + match[0].length
		await page.evaluate(
			({ sceneId, from, to }) =>
				window.editor.pane.jumpTo(
					{ sceneId, offset: from },
					{ focus: true, select: { from: { sceneId, offset: from }, to: { sceneId, offset: to } } },
				),
			{ sceneId: scene, from, to },
		)
		await page.keyboard.press(`${mod}+x`)
		await expect.poll(() => textOf(page, scene)).toBe(text.slice(0, from) + text.slice(to))
		await page.keyboard.press(`${mod}+v`)
		await expect.poll(() => textOf(page, scene)).toBe(text)
	})

	test('a paste with nothing the editor can hold leaves a selection across scenes', async ({
		page,
	}) => {
		test.setTimeout(120_000)
		await openFixture(page)
		const { span, before, sel } = await selectAcross(page, 'scene-20-1', 'scene-20-3')
		await page.evaluate(() =>
			window.editor.paste({ 'text/html': '<img src="data:image/png;base64,iVBORw0KGgo=">' }),
		)
		await settle(page)
		expect(await textsOf(page, span)).toEqual(before)
		expect(await selection(page)).toEqual(sel)
	})

	test('Alt with a letter is a command outside Apple systems, not typing', async ({ page }) => {
		test.setTimeout(120_000)
		await openFixture(page)
		test.skip(await usesCommand(page), 'Alt types characters on Apple systems')
		const { span, before } = await selectAcross(page, 'scene-20-1', 'scene-20-3')
		await page.keyboard.press('Alt+d')
		await page.keyboard.press('Alt+f')
		await settle(page)
		expect(await textsOf(page, span)).toEqual(before)
	})

	test('Shift+Delete cuts a selection across scenes outside Apple systems', async ({ page }) => {
		test.setTimeout(120_000)
		await openFixture(page)
		test.skip(await usesCommand(page), 'Shift+Delete deletes forward on Apple systems')
		await page.evaluate(() => {
			const w = window as unknown as { cuts: string[] }
			w.cuts = []
			// What the pane writes on the cut event's data (readable only while the event runs).
			const setData = DataTransfer.prototype.setData
			DataTransfer.prototype.setData = function (format, data) {
				if (format === 'text/plain') w.cuts.push(data)
				return setData.call(this, format, data)
			}
			window.addEventListener('cut', () => w.cuts.push('cut'), true)
		})
		const { span, before } = await selectAcross(page, 'scene-20-1', 'scene-20-3')
		await page.keyboard.press('Shift+Delete')
		await expect.poll(() => textsOf(page, span)).toEqual(replaced(before, ''))
		const cuts = await page.evaluate(() => (window as unknown as { cuts: string[] }).cuts)
		expect(cuts).toHaveLength(2)
		expect(cuts[0]).toBe('cut')
		const first = (before[0] as string).slice(7).split('\n')[0] as string
		expect(cuts[1]?.startsWith(first)).toBe(true)
	})

	test('moving or trashing an end scene ends the selection', async ({ page }) => {
		test.setTimeout(120_000)
		await openFixture(page)
		const ids = await manuscript(page)
		const [a, b, c] = ['scene-20-1', 'scene-20-2', 'scene-20-3']
		const between = ids.slice(ids.indexOf(c), ids.indexOf('scene-22-2') + 1)
		const betweenTexts = await textsOf(page, between)
		await jump(page, a, 5)
		await setSelection(page, { sceneId: a, offset: 5 }, { sceneId: b, offset: 5 })
		await expect.poll(async () => (await head(page))?.sceneId).toBe(b)

		// Moved after scenes that were never selected: the selection would now cover them.
		await page.evaluate(
			({ b, after }) => {
				const store = window.editor.project.store
				return store.move(b, store.node(after)?.parentId ?? null, after)
			},
			{ b, after: 'scene-22-2' },
		)
		await expect.poll(() => acrossScenes(page)).toBe(false)
		await expect(page.locator('.xsel-on')).toHaveCount(0)
		await page.evaluate(() => window.editor.pane.focus())
		await page.keyboard.press('Backspace')
		await settle(page)
		expect(await textsOf(page, between)).toEqual(betweenTexts)

		// Trashed: nothing is left to select to.
		const [p, q] = (await shortRun(page, 2, 'scene-25-1')) as [string, string]
		await jump(page, p, 2)
		await setSelection(page, { sceneId: p, offset: 2 }, { sceneId: q, offset: 3 })
		await expect.poll(async () => (await head(page))?.sceneId).toBe(q)
		await page.evaluate((q) => window.editor.project.store.trash(q), q)
		await expect.poll(() => acrossScenes(page)).toBe(false)
		await expect(page.locator('.xsel-on')).toHaveCount(0)
	})

	test('Shift+Right steps over an emoji at the start of the next scene whole', async ({ page }) => {
		test.setTimeout(120_000)
		await openFixture(page)
		const [a, b] = (await shortRun(page, 2, 'scene-2-1')) as [string, string]
		const aText = await textOf(page, a)
		const bText = await textOf(page, b)
		await page.evaluate((b) => window.editor.insertAtStart(b, '😀'), b)
		await jump(page, a, aText.length)
		await page.keyboard.press('Shift+ArrowRight')
		await page.keyboard.press('Shift+ArrowRight')
		await expect.poll(() => head(page)).toEqual({ sceneId: b, offset: 2 })
		await page.keyboard.press('Delete')
		await expect.poll(() => textOf(page, b)).toBe(bText)
		expect(await textOf(page, a)).toBe(aText)
	})

	test('a composition (an input method) replaces a selection across scenes', async ({
		page,
		browserName,
	}) => {
		test.skip(browserName !== 'chromium', 'composition is driven through the DevTools protocol')
		test.setTimeout(120_000)
		await openFixture(page)
		const { span, before } = await selectAcross(page, 'scene-20-1', 'scene-20-3')
		const cdp = await page.context().newCDPSession(page)
		await cdp.send('Input.imeSetComposition', { text: 'e', selectionStart: 1, selectionEnd: 1 })
		await cdp.send('Input.imeSetComposition', { text: 'é', selectionStart: 1, selectionEnd: 1 })
		await cdp.send('Input.insertText', { text: 'é' })
		await expect.poll(() => textsOf(page, span)).toEqual(replaced(before, 'é'))
		expect(await head(page)).toEqual({ sceneId: span[0], offset: 8 })
	})

	test('compositions back to back replace a selection across scenes as one undo step', async ({
		page,
		browserName,
	}) => {
		test.skip(browserName !== 'chromium', 'composition is driven through the DevTools protocol')
		test.setTimeout(120_000)
		await openFixture(page)
		const apple = await usesCommand(page)
		const { span, before } = await selectAcross(page, 'scene-20-1', 'scene-20-3')
		const cdp = await page.context().newCDPSession(page)
		// Korean syllables: each composition ends as the next begins.
		for (const syllable of ['한', '글']) {
			await cdp.send('Input.imeSetComposition', {
				text: syllable,
				selectionStart: 1,
				selectionEnd: 1,
			})
			await cdp.send('Input.insertText', { text: syllable })
		}
		await expect.poll(() => textsOf(page, span)).toEqual(replaced(before, '한글'))
		expect(await head(page)).toEqual({ sceneId: span[0], offset: 9 })
		await page.keyboard.press(apple ? 'Meta+z' : 'Control+z')
		await expect.poll(() => textsOf(page, span)).toEqual(before)
	})

	test('a space typed as a composed word ends follows the word', async ({ page, browserName }) => {
		test.skip(browserName !== 'chromium', 'composition is driven through the DevTools protocol')
		test.setTimeout(120_000)
		await openFixture(page)
		const { span, before } = await selectAcross(page, 'scene-20-1', 'scene-20-3')
		const cdp = await page.context().newCDPSession(page)
		await cdp.send('Input.imeSetComposition', { text: 'wor', selectionStart: 3, selectionEnd: 3 })
		await cdp.send('Input.imeSetComposition', { text: 'word', selectionStart: 4, selectionEnd: 4 })
		await cdp.send('Input.insertText', { text: 'word' })
		await cdp.send('Input.insertText', { text: ' ' })
		await expect.poll(() => textsOf(page, span)).toEqual(replaced(before, 'word '))
		expect(await head(page)).toEqual({ sceneId: span[0], offset: 12 })
	})

	test('keys typed while the caret waits for a scene to load land where it moved', async ({
		page,
	}) => {
		test.setTimeout(120_000)
		await openFixture(page)
		const apple = await usesCommand(page)
		const ids = await manuscript(page)
		const last = ids.at(-1) as string
		const first = ids[0] as string
		const [firstText, lastText] = await textsOf(page, [first, last])
		await jump(page, first, 0)
		await slowLoads(page, 600)
		await page.keyboard.press(apple ? 'Meta+ArrowDown' : 'Control+End')
		await page.keyboard.type('ZZ')
		await expect.poll(() => textOf(page, last), { timeout: 10_000 }).toBe(`${lastText}ZZ`)
		expect(await textOf(page, first)).toBe(firstText)
	})

	test('keys typed while a change across scenes is stored are applied after it, in order', async ({
		page,
	}) => {
		test.setTimeout(120_000)
		await openFixture(page)
		const { span, before } = await selectAcross(page, 'scene-30-1', 'scene-33-1')
		await slowLoads(page, 600)
		await page.keyboard.press('Backspace')
		await page.keyboard.type('Hello')
		await expect
			.poll(() => textsOf(page, span), { timeout: 15_000 })
			.toEqual(replaced(before, 'Hello'))
	})

	test('a tree change while a change waits for its scenes refuses the change', async ({ page }) => {
		test.setTimeout(120_000)
		await openFixture(page)
		const { ids, span, before } = await selectAcross(page, 'scene-30-1', 'scene-33-1')
		const moved = span[2] as string
		await slowLoads(page, 800)
		await page.keyboard.press('Backspace')
		await page.evaluate(
			({ moved, after }) => {
				const store = window.editor.project.store
				return store.move(moved, store.node(after)?.parentId ?? null, after)
			},
			{ moved, after: ids[ids.indexOf('scene-50-1')] as string },
		)
		await expect
			.poll(() => toasts(page), { timeout: 10_000 })
			.toContain('Nothing was changed: the manuscript changed before the change could be made.')
		expect(await textsOf(page, span)).toEqual(before)
	})

	test('a cut whose clipboard write never finishes is given up, with a message', async ({
		page,
	}) => {
		test.setTimeout(120_000)
		await openFixture(page)
		const { span, before, sel } = await selectAcross(page, 'scene-30-1', 'scene-33-1')
		await breakClipboard(page, 'hang')
		await clipboardEvent(page, 'cut')
		await expect
			.poll(() => toasts(page), { timeout: 15_000 })
			.toContain('Nothing was changed: it took too long. Try again.')
		expect(await textsOf(page, span)).toEqual(before)
		await expect.poll(() => selection(page)).toEqual(sel)
		// The pane takes input again.
		await page.keyboard.type('x')
		await expect.poll(() => textsOf(page, span)).toEqual(replaced(before, 'x'))
	})

	test('a failed copy or cut says so and keeps the selection', async ({ page }) => {
		test.setTimeout(120_000)
		await openFixture(page)
		const { span, before, sel } = await selectAcross(page, 'scene-30-1', 'scene-33-1')
		await breakClipboard(page, 'reject')
		await clipboardEvent(page, 'copy')
		await expect.poll(() => toasts(page)).toContain('The selection could not be copied.')
		expect(await selection(page)).toEqual(sel)
		await clipboardEvent(page, 'cut')
		await expect
			.poll(() => toasts(page))
			.toContain('Nothing was cut: the selection could not be copied.')
		expect(await textsOf(page, span)).toEqual(before)
		await expect.poll(() => selection(page)).toEqual(sel)
	})

	test('the announcement of a selection is cleared with it', async ({ page }) => {
		test.setTimeout(120_000)
		await openFixture(page)
		await selectAcross(page, 'scene-20-1', 'scene-20-3')
		const live = page.locator('.fj-editor__live')
		await expect(live).toHaveText(/^Selected 3 scenes/)
		await page.keyboard.press('Escape')
		await expect.poll(() => acrossScenes(page)).toBe(false)
		await expect(live).toHaveText('')
	})

	test('a selection ends when the snapshot of its unmounted end scene is restored', async ({
		page,
	}) => {
		test.setTimeout(180_000)
		await openFixture(page)
		const mod = (await usesCommand(page)) ? 'Meta' : 'Control'
		const ids = await manuscript(page)
		const last = ids.at(-1) as string
		const snapshot = await page.evaluate((id) => window.editor.snapshot(id), last)
		await page.evaluate(
			(id) => window.editor.insertAtStart(id, 'Written after the snapshot. '),
			last,
		)
		await jump(page, ids[0] as string, 3)
		await page.keyboard.press(`${mod}+a`)
		await page.keyboard.press(`${mod}+a`)
		await expect.poll(async () => (await head(page))?.sceneId).toBe(last)
		expect(await page.evaluate(() => window.editor.mounted())).not.toContain(last)
		await page.evaluate((id) => window.editor.restoreSnapshot(id), snapshot)
		// Its end offset was counted in the text the restore replaced.
		await expect.poll(async () => (await head(page))?.sceneId ?? null).not.toBe(last)
	})
})

test('on a touch screen a swipe keeps Select all and a tap ends it', async ({ page }) => {
	test.setTimeout(180_000)
	await openFixture(page)
	const scene = 'scene-8-2'
	await jump(page, scene, 5)
	const menu = page.getByRole('toolbar', { name: 'Selection' })
	await expect(menu).toBeVisible()
	await menu.getByRole('button', { name: 'Select scene' }).tap()
	await menu.getByRole('button', { name: 'Select all' }).tap()
	const ids = await manuscript(page)
	await expect.poll(async () => (await head(page))?.sceneId).toBe(ids.at(-1))
	const all = (await selection(page)) as { anchor: Pos; head: Pos }

	const touch = (steps: [type: string, dy: number][]) =>
		page.evaluate(
			({ scene, steps }) => {
				const block = document.querySelector(
					`.slot[data-scene-id="${scene}"] .ProseMirror > *`,
				) as HTMLElement
				const r = block.getBoundingClientRect()
				for (const [type, dy] of steps) {
					block.dispatchEvent(
						new PointerEvent(type, {
							pointerId: 7,
							pointerType: 'touch',
							isPrimary: true,
							button: 0,
							clientX: r.left + 20,
							clientY: r.top + 10 + dy,
							bubbles: true,
							cancelable: true,
						}),
					)
				}
			},
			{ scene, steps },
		)

	// A swipe: the system takes the touch over to scroll.
	await touch([
		['pointerdown', 0],
		['pointermove', -30],
		['pointercancel', -30],
	])
	await frames(page)
	expect(await selection(page)).toEqual(all)
	// A tap.
	await touch([
		['pointerdown', 0],
		['pointerup', 2],
	])
	await expect.poll(async () => (await selection(page))?.head.sceneId).not.toBe(ids.at(-1))
})
