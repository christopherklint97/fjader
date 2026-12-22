// Cross-scene editing on the fixture (docs/specs/07-cross-scene-editing.md, "Acceptance criteria"),
// through the editor harness page (tests/harness/editor.ts). Copy and paste go through the pane's
// own clipboard handlers with the harness's events, not the system clipboard.
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from '../persistent-context'
import { desktop } from '../viewports'
import { usesCommand } from './app'

test.skip(
	!process.env.CI && !existsSync(path.resolve('dist-harness/fixture.fjader')),
	'needs bun run build:harness',
)

const GEN = '00000000-0000-4000-8000-0000000000a1'
const WORD = /[\p{L}\p{N}\p{M}_'’]+/gu

interface Pos {
	sceneId: string
	offset: number
}

async function openFixture(page: Page) {
	await page.goto('./harness/editor.html')
	await page.waitForFunction(() => window.editor?.ready === true)
	await page.evaluate(async () => {
		await window.editor.importFixture()
		await window.editor.open()
	})
	await page.waitForFunction(() => performance.getEntriesByName('fjader:caret-ready').length > 0)
}

const jump = (page: Page, sceneId: string, offset: number) =>
	page.evaluate(
		({ sceneId, offset }) => window.editor.pane.jumpTo({ sceneId, offset }, { focus: true }),
		{ sceneId, offset },
	)

const textOf = (page: Page, sceneId: string) =>
	page.evaluate((id) => window.editor.text(id), sceneId)

const selection = (page: Page) => page.evaluate(() => window.editor.pane.selection())
const head = async (page: Page) => (await selection(page))?.head ?? null

const setSelection = (page: Page, anchor: Pos, head: Pos) =>
	page.evaluate((sel) => window.editor.pane.setSelection(sel), { anchor, head })

const frames = (page: Page, count = 3) =>
	page.evaluate(async (count) => {
		for (let i = 0; i < count; i++) await window.editor.frame()
	}, count)

/** `count` consecutive scenes from `after` on, each at most `words` words long. */
const shortRun = (page: Page, count: number, after: string, words = 250) =>
	page.evaluate(
		({ count, after, words }) => {
			const store = window.editor.project.store
			const ids = store.manuscript()
			for (let i = Math.max(0, ids.indexOf(after)); i + count <= ids.length; i++) {
				const run = ids.slice(i, i + count)
				if (run.every((id) => store.stats(id).words <= words)) return run
			}
			throw new Error('no run of short scenes')
		},
		{ count, after, words },
	)

/** The clipboard's plain text for a scene's text between two offsets: blocks separated by an
 * empty line, a scene break as "#" (model/text.ts writes a scene break as an empty line). */
const plain = (text: string) =>
	text
		.split('\n')
		.map((line) => (line === '' ? '#' : line))
		.join('\n\n')

const caretX = (page: Page) =>
	page.evaluate(() => {
		const range = getSelection()?.getRangeAt(0)
		return range?.getClientRects()[0]?.left ?? range?.getBoundingClientRect().left ?? 0
	})

/** Scrolls the scene's slot to the top of the view. */
const scrollToTop = async (page: Page, sceneId: string, by = 0) => {
	await page.evaluate(
		({ id, by }) => {
			const s = window.editor.scroller()
			const slot = window.editor.slotOf(id) as HTMLElement
			s.scrollTop += slot.getBoundingClientRect().top - s.getBoundingClientRect().top + by
		},
		{ id: sceneId, by },
	)
	await frames(page)
}

test.describe('with a keyboard and a mouse', () => {
	test.use(desktop)

	test('1-3: the caret crosses scene boundaries; Backspace at a boundary deletes nothing', async ({
		page,
	}) => {
		test.setTimeout(180_000)
		await openFixture(page)
		const apple = await usesCommand(page)
		const word = apple ? 'Alt' : 'Control'
		const [a, b] = (await shortRun(page, 2, 'scene-2-1')) as [string, string]
		const aText = await textOf(page, a)
		const bText = await textOf(page, b)

		// 1: Right and Left at the edges.
		await jump(page, a, aText.length)
		await page.keyboard.press('ArrowRight')
		await expect.poll(() => head(page)).toEqual({ sceneId: b, offset: 0 })
		await page.keyboard.press('ArrowLeft')
		await expect.poll(() => head(page)).toEqual({ sceneId: a, offset: aText.length })

		// 1: Down from the last line keeps the horizontal position; Up comes back.
		const lastLine = aText.slice(aText.lastIndexOf('\n') + 1)
		// A few characters into the last visual line.
		await jump(page, a, aText.length)
		await page.keyboard.press(apple ? 'Meta+ArrowLeft' : 'Home')
		for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
		const x = await caretX(page)
		await page.keyboard.press('ArrowDown')
		await expect.poll(async () => (await head(page))?.sceneId).toBe(b)
		expect((await head(page))?.offset).toBeLessThan(bText.indexOf('\n'))
		expect(Math.abs((await caretX(page)) - x)).toBeLessThan(15)
		await page.keyboard.press('ArrowUp')
		await expect.poll(async () => (await head(page))?.sceneId).toBe(a)
		expect((await head(page))?.offset).toBeGreaterThan(aText.length - lastLine.length)
		expect(Math.abs((await caretX(page)) - x)).toBeLessThan(15)

		// 2: word movement.
		await jump(page, a, aText.length)
		await page.keyboard.press(`${word}+ArrowRight`)
		const firstWord = [...bText.matchAll(WORD)][0] as RegExpMatchArray
		await expect
			.poll(() => head(page))
			.toEqual({ sceneId: b, offset: (firstWord.index ?? 0) + firstWord[0].length })
		await jump(page, b, 0)
		await page.keyboard.press(`${word}+ArrowLeft`)
		const lastWord = [...aText.matchAll(WORD)].at(-1) as RegExpMatchArray
		await expect.poll(() => head(page)).toEqual({ sceneId: a, offset: lastWord.index })

		// 2: Page Down and Page Up keep the caret's place on the screen.
		await jump(page, a, 0)
		await scrollToTop(page, a, -40)
		const top = await page.evaluate(() => window.editor.scroller().scrollTop)
		await page.keyboard.press('PageDown')
		await expect
			.poll(() => page.evaluate(() => window.editor.scroller().scrollTop))
			.toBeGreaterThan(top + 300)
		await expect.poll(async () => (await head(page))?.sceneId).not.toBe(a)
		expect((await page.evaluate(() => window.editor.caret())).inView).toBe(true)
		await page.keyboard.press('PageUp')
		await expect.poll(() => head(page)).toEqual({ sceneId: a, offset: 0 })

		// 2: document end and start.
		const ids = await page.evaluate(() => window.editor.project.store.manuscript())
		const lastId = ids.at(-1) as string
		const lastText = await textOf(page, lastId)
		await page.keyboard.press(apple ? 'Meta+ArrowDown' : 'Control+End')
		await expect.poll(() => head(page)).toEqual({ sceneId: lastId, offset: lastText.length })
		expect(await page.evaluate(() => window.editor.caret())).toMatchObject({
			sceneId: lastId,
			inView: true,
		})
		await page.keyboard.press(apple ? 'Meta+ArrowUp' : 'Control+Home')
		await expect.poll(() => head(page)).toEqual({ sceneId: ids[0], offset: 0 })

		// 3: Backspace at the start of a scene moves to the end of the previous one; a second
		// deletes that scene's last character.
		await jump(page, b, 0)
		await page.keyboard.press('Backspace')
		await expect.poll(() => head(page)).toEqual({ sceneId: a, offset: aText.length })
		expect(await textOf(page, a)).toBe(aText)
		expect(await textOf(page, b)).toBe(bText)
		await page.keyboard.press('Backspace')
		await expect.poll(() => textOf(page, a)).toBe(aText.slice(0, -1))
	})

	test('4, 6, 12: a mouse drag across scenes, copying it and the whole manuscript, scrolling away', async ({
		page,
	}) => {
		test.setTimeout(240_000)
		await openFixture(page)
		const mod = (await usesCommand(page)) ? 'Meta' : 'Control'
		// The middle scene is short, so that the drag's two ends are on the screen together.
		const [b] = (await shortRun(page, 1, 'scene-3-1', 150)) as [string]
		const ids = await page.evaluate(() => window.editor.project.store.manuscript())
		const a = ids[ids.indexOf(b) - 1] as string
		const c = ids[ids.indexOf(b) + 1] as string
		const [aText, bText, cText] = (await Promise.all([a, b, c].map((id) => textOf(page, id)))) as [
			string,
			string,
			string,
		]
		await jump(page, b, 0)
		await scrollToTop(page, b, -120)
		const lastLine = aText.slice(aText.lastIndexOf('\n') + 1)
		const fromIndex = Math.min(12, lastLine.length - 1)
		const anchor = { sceneId: a, offset: aText.length - lastLine.length + fromIndex }
		const headPos = { sceneId: c, offset: 9 }

		// 4: drag from a's last paragraph to c's first.
		const from = await page.evaluate(([id, i]) => window.editor.pointAt(id, i, true), [
			a,
			fromIndex,
		] as const)
		const to = await page.evaluate(([id, i]) => window.editor.pointAt(id, i), [c, 9] as const)
		await page.mouse.move(from.x, from.y)
		await page.mouse.down()
		await page.mouse.move(to.x, to.y, { steps: 12 })
		await page.mouse.up()
		expect(await selection(page)).toEqual({ anchor, head: headPos })
		// The middle scene is drawn selected; the announcement gives the size.
		await expect(page.locator(`.slot[data-scene-id="${b}"] .xsel`).first()).toBeVisible()
		await expect(page.locator('.fj-editor__live')).toHaveText(/^Selected 3 scenes, [\d,]+ words$/)

		// 6: the copy is the text between, computed from the stored documents.
		const expected = [
			plain(aText.slice(anchor.offset)),
			plain(bText),
			plain(cText.slice(0, headPos.offset)),
		].join('\n\n')
		expect((await page.evaluate(() => window.editor.copy())).text).toBe(expected)

		// 12: both ends stay mounted 60,000 px away, and the selection is unchanged on return.
		const back = await page.evaluate(() => window.editor.scroller().scrollTop)
		await page.evaluate(() => {
			window.editor.scroller().scrollTop += 60_000
		})
		await frames(page, 5)
		const mounted = await page.evaluate(() => window.editor.mounted())
		expect(mounted).toContain(a)
		expect(mounted).toContain(c)
		await page.evaluate((top) => {
			window.editor.scroller().scrollTop = top
		}, back)
		await frames(page, 5)
		expect(await selection(page)).toEqual({ anchor, head: headPos })
		await expect(page.locator(`.slot[data-scene-id="${b}"] .xsel`).first()).toBeVisible()

		// 6: Select All selects the scene, then the manuscript; the copy is all of it.
		await jump(page, b, 3)
		await page.keyboard.press(`${mod}+a`)
		await expect
			.poll(() => selection(page))
			.toEqual({
				anchor: { sceneId: b, offset: 0 },
				head: { sceneId: b, offset: bText.length },
			})
		await page.keyboard.press(`${mod}+a`)
		const lastId = ids.at(-1) as string
		const lastText = await textOf(page, lastId)
		await expect
			.poll(() => selection(page))
			.toEqual({
				anchor: { sceneId: ids[0], offset: 0 },
				head: { sceneId: lastId, offset: lastText.length },
			})
		const whole = await page.evaluate(async () => {
			const texts: string[] = []
			for (const id of window.editor.project.store.manuscript()) {
				texts.push(await window.editor.text(id))
			}
			return texts
		})
		const copied = (await page.evaluate(() => window.editor.copy())).text
		expect(copied.length).toBeGreaterThan(1_500_000)
		expect(copied).toBe(whole.map(plain).join('\n\n'))
	})

	test('5, 11: Shift+Down across a boundary and back; a drag to the bottom edge scrolls', async ({
		page,
	}) => {
		test.setTimeout(180_000)
		await openFixture(page)
		const [a, b] = (await shortRun(page, 2, 'scene-5-1')) as [string, string]
		const aText = await textOf(page, a)

		// 5: Shift+Down extends into the next scene; Shift+Up shrinks it back.
		const lastLine = aText.slice(aText.lastIndexOf('\n') + 1)
		const start = aText.length - lastLine.length + Math.floor(lastLine.length / 3)
		await jump(page, a, start)
		let presses = 0
		while ((await head(page))?.sceneId !== b && presses < 6) {
			await page.keyboard.press('Shift+ArrowDown')
			presses++
			await frames(page, 1)
		}
		await expect.poll(async () => (await head(page))?.sceneId).toBe(b)
		expect((await selection(page))?.anchor).toEqual({ sceneId: a, offset: start })
		await expect(page.locator(`.slot[data-scene-id="${b}"] .xsel`).first()).toBeVisible()
		for (let i = 0; i < presses; i++) await page.keyboard.press('Shift+ArrowUp')
		await expect.poll(async () => (await head(page))?.sceneId).toBe(a)
		expect((await selection(page))?.anchor).toEqual({ sceneId: a, offset: start })
		await expect(page.locator('.xsel-on')).toHaveCount(0)

		// 11: dragging to the bottom edge scrolls and extends into scenes mounted on the way.
		await jump(page, a, 0)
		await scrollToTop(page, a)
		const top = await page.evaluate(() => window.editor.scroller().scrollTop)
		const from = await page.evaluate((id) => window.editor.pointAt(id, 2), a)
		const box = await page.locator('.fj-editor').boundingBox()
		if (!box) throw new Error('no editor')
		await page.mouse.move(from.x, from.y)
		await page.mouse.down()
		await page.mouse.move(from.x, box.y + box.height - 4, { steps: 8 })
		await expect
			.poll(() => page.evaluate(() => window.editor.scroller().scrollTop), { timeout: 15_000 })
			.toBeGreaterThan(top + 3000)
		const ids = await page.evaluate(() => window.editor.project.store.manuscript())
		const reached = (await head(page))?.sceneId as string
		expect(ids.indexOf(reached)).toBeGreaterThan(ids.indexOf(a) + 2)
		await page.mouse.up()
		expect((await selection(page))?.anchor).toEqual({ sceneId: a, offset: 2 })
		await expect(page.locator(`.slot[data-scene-id="${reached}"] .xsel`).first()).toBeAttached()
	})

	test('7-10: editing, undo, bold and provenance across scenes', async ({ page }) => {
		test.setTimeout(240_000)
		await openFixture(page)
		const mod = (await usesCommand(page)) ? 'Meta' : 'Control'

		// 7 and 8, first with all three scenes mounted, then with twelve unmounted between.
		for (const [a, c] of [
			['scene-20-1', 'scene-20-3'],
			['scene-30-1', 'scene-33-1'],
		] as const) {
			const ids = await page.evaluate(() => window.editor.project.store.manuscript())
			const span = ids.slice(ids.indexOf(a), ids.indexOf(c) + 1)
			const before = await Promise.all(span.map((id) => textOf(page, id)))
			const after = (texts: string[]) =>
				texts.map((text, i) =>
					i === 0 ? `${text.slice(0, 7)}x` : i === texts.length - 1 ? text.slice(5) : '',
				)
			await jump(page, a, 7)
			await setSelection(page, { sceneId: a, offset: 7 }, { sceneId: c, offset: 5 })
			await expect.poll(async () => (await head(page))?.sceneId).toBe(c)
			await page.keyboard.type('x')
			await expect
				.poll(() => Promise.all(span.map((id) => textOf(page, id))))
				.toEqual(after(before))
			expect(await head(page)).toEqual({ sceneId: a, offset: 8 })
			for (const id of span)
				await expect(page.locator(`.slot[data-scene-id="${id}"]`)).toHaveCount(1)
			await page.keyboard.press(`${mod}+z`)
			await expect.poll(() => Promise.all(span.map((id) => textOf(page, id)))).toEqual(before)
			await page.keyboard.press(`${mod}+Shift+z`)
			await expect
				.poll(() => Promise.all(span.map((id) => textOf(page, id))))
				.toEqual(after(before))
		}

		// 9: bold over a selection whose middle scenes are not mounted.
		const ids = await page.evaluate(() => window.editor.project.store.manuscript())
		const [a, c] = ['scene-40-1', 'scene-42-1']
		const middle = ids[ids.indexOf(c) - 2] as string
		await jump(page, a, 0)
		await setSelection(page, { sceneId: a, offset: 5 }, { sceneId: c, offset: 6 })
		await expect.poll(async () => (await head(page))?.sceneId).toBe(c)
		expect(await page.evaluate(() => window.editor.mounted())).not.toContain(middle)
		expect(await page.evaluate(() => window.editor.pane.run('toggleStrong'))).toBe(true)
		const flat = (text: string) => text.replace(/\n/g, '')
		const [aText, middleText, cText] = (await Promise.all(
			[a, middle, c].map((id) => textOf(page, id)),
		)) as [string, string, string]
		await expect
			.poll(
				async () => (await page.evaluate((id) => window.editor.marked(id, 'strong'), middle)).text,
			)
			.toBe(flat(middleText))
		expect((await page.evaluate((id) => window.editor.marked(id, 'strong'), a)).text).toBe(
			flat(aText.slice(5)),
		)
		expect((await page.evaluate((id) => window.editor.marked(id, 'strong'), c)).text).toBe(
			flat(cText.slice(0, 6)),
		)
		// The selection stays, so that the command can be undone with the same keys.
		expect(await selection(page)).toEqual({
			anchor: { sceneId: a, offset: 5 },
			head: { sceneId: c, offset: 6 },
		})

		// 10: text written by AI keeps its provenance when copied and pasted into another scene;
		// the same words from a plain-text clipboard are plain.
		const source = 'scene-50-1'
		const sourceText = await textOf(page, source)
		await page.evaluate(({ id, gen }) => window.editor.addProvenance(id, 0, 12, gen), {
			id: source,
			gen: GEN,
		})
		await page.evaluate(
			(sceneId) =>
				window.editor.pane.jumpTo(
					{ sceneId, offset: 0 },
					{ select: { from: { sceneId, offset: 0 }, to: { sceneId, offset: 12 } } },
				),
			source,
		)
		const copied = await page.evaluate(() => window.editor.copy())
		expect(copied.text).toBe(sourceText.slice(0, 12))
		const target = 'scene-60-1'
		await jump(page, target, 0)
		await page.evaluate((data) => window.editor.paste(data), {
			'text/plain': copied.text,
			'text/html': copied.html,
		})
		await expect
			.poll(() => page.evaluate((id) => window.editor.marked(id, 'provenance'), target))
			.toEqual({ text: sourceText.slice(0, 12), attrs: [{ origin: 'ai', gen: GEN }] })
		const plainTarget = 'scene-61-1'
		await jump(page, plainTarget, 0)
		await page.evaluate((text) => window.editor.paste({ 'text/plain': text }), copied.text)
		await expect
			.poll(() => textOf(page, plainTarget))
			.toMatch(new RegExp(`^${sourceText.slice(0, 12)}`))
		expect(
			(await page.evaluate((id) => window.editor.marked(id, 'provenance'), plainTarget)).text,
		).toBe('')

		// Pasting over a selection that spans scenes replaces it, with provenance.
		const [p, q] = ['scene-70-1', 'scene-70-2']
		const pText = await textOf(page, p)
		await jump(page, p, 0)
		await setSelection(page, { sceneId: p, offset: 4 }, { sceneId: q, offset: 3 })
		await expect.poll(async () => (await head(page))?.sceneId).toBe(q)
		await page.evaluate((data) => window.editor.paste(data), {
			'text/plain': copied.text,
			'text/html': copied.html,
		})
		await expect.poll(() => textOf(page, p)).toBe(pText.slice(0, 4) + sourceText.slice(0, 12))
		expect((await page.evaluate((id) => window.editor.marked(id, 'provenance'), p)).attrs).toEqual([
			{ origin: 'ai', gen: GEN },
		])
	})
})

test('13: the selection menu on a touch screen selects the scene, then everything', async ({
	page,
}) => {
	test.setTimeout(180_000)
	await openFixture(page)
	const scene = 'scene-8-2'
	const text = await textOf(page, scene)
	await jump(page, scene, 5)
	const menu = page.getByRole('toolbar', { name: 'Selection' })
	await expect(menu).toBeVisible()
	await menu.getByRole('button', { name: 'Select scene' }).tap()
	await expect
		.poll(() => selection(page))
		.toEqual({
			anchor: { sceneId: scene, offset: 0 },
			head: { sceneId: scene, offset: text.length },
		})
	await menu.getByRole('button', { name: 'Select all' }).tap()
	const ids = await page.evaluate(() => window.editor.project.store.manuscript())
	const lastId = ids.at(-1) as string
	const lastText = await textOf(page, lastId)
	await expect
		.poll(() => selection(page))
		.toEqual({
			anchor: { sceneId: ids[0], offset: 0 },
			head: { sceneId: lastId, offset: lastText.length },
		})
})
