// The editor pane on the fixture (docs/specs/05-editor-windowing.md, "Acceptance criteria"), through
// the editor harness page (tests/harness/editor.ts): criteria 1 to 11. The app's own screen is
// tested in editor-app.e2e.ts.
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { FIXTURE } from '../perf/fixture-shape'
import { expect, test } from '../persistent-context'
import { usesCommand } from './app'

// Locally the suite needs the harness build; in CI a missing fixture is a failure, not a skip.
test.skip(
	!process.env.CI && !existsSync(path.resolve('dist-harness/fixture.fjader')),
	'needs bun run build:harness',
)

const CARET_READY = 'fjader:caret-ready'

async function load(page: Page, query: string) {
	await page.goto(`./harness/editor.html${query}`)
	await page.waitForFunction(() => window.editor?.ready === true)
}

async function openFixture(page: Page, query = '', options: { fresh?: boolean } = {}) {
	await load(page, query)
	const fresh = options.fresh ?? true
	await page.evaluate(async (fresh) => {
		if (fresh) await window.editor.importFixture()
		await window.editor.open()
	}, fresh)
	await page.waitForFunction((mark) => performance.getEntriesByName(mark).length > 0, CARET_READY)
}

async function jump(page: Page, sceneId: string, offset: number, focus = true) {
	await page.evaluate(
		({ sceneId, offset, focus }) => window.editor.pane.jumpTo({ sceneId, offset }, { focus }),
		{ sceneId, offset, focus },
	)
}

const textOf = (page: Page, sceneId: string) =>
	page.evaluate((id) => window.editor.text(id), sceneId)

const frames = (page: Page, count = 3) =>
	page.evaluate(async (count) => {
		for (let i = 0; i < count; i++) await window.editor.frame()
	}, count)

for (const mode of ['script', 'native'] as const) {
	// Criterion 11: with ?anchor=native, criteria 1 to 5 still pass.
	const query = mode === 'native' ? '?anchor=native' : ''

	test(`1: typing 500 characters in a scene's middle survives reopening (${mode} anchoring)`, async ({
		page,
	}) => {
		test.setTimeout(180_000)
		await openFixture(page, query)
		const sceneId = 'scene-75-2'
		const before = await textOf(page, sceneId)
		const offset = Math.floor(before.length / 2)
		await jump(page, sceneId, offset)
		const typed = 'The rain kept on through the night. '.repeat(14).slice(0, 500)
		await page.keyboard.type(typed)
		const expected = before.slice(0, offset) + typed + before.slice(offset)
		expect(await textOf(page, sceneId)).toBe(expected)

		await page.evaluate(() => window.editor.close())
		await page.reload()
		await openFixture(page, query, { fresh: false })
		expect(await textOf(page, sceneId)).toBe(expected)
		// The pane reopened at the caret, and shows the text.
		await expect(page.locator(`.slot[data-scene-id="${sceneId}"] .ProseMirror`)).toContainText(
			typed.slice(0, 120),
		)
		expect(await page.evaluate(() => window.editor.caret().sceneId)).toBe(sceneId)
	})

	test(`2-5: windowing, pinning, jumps and width changes (${mode} anchoring)`, async ({
		page,
		browserName,
	}) => {
		// Playwright's WebKit has no scroll anchoring of its own (a reflow above the viewport leaves
		// scrollTop as it was), so with ?anchor=native nothing holds the text still there.
		test.skip(
			mode === 'native' && browserName === 'webkit',
			'WebKit has no native scroll anchoring',
		)
		test.setTimeout(240_000)
		await openFixture(page, query)

		// 4: a jump to scenes never mounted places the caret at the offset, in view, with focus.
		for (const [sceneId, offset] of [
			['scene-120-3', 37],
			[FIXTURE.bigSceneId, 30_000],
			['scene-2-1', 0],
		] as const) {
			expect(await page.evaluate(() => window.editor.mounted())).not.toContain(sceneId)
			await jump(page, sceneId, offset)
			expect(await page.evaluate(() => window.editor.pane.selection()?.head)).toEqual({
				sceneId,
				offset,
			})
			expect(await page.evaluate(() => window.editor.caret())).toEqual({
				sceneId,
				inView: true,
				focused: true,
			})
		}

		// 2: scrolling from the first scene to the last never mounts more than the window and the
		// pinned scenes, and the document stays under 2,500 elements.
		const run = await page.evaluate(() => {
			const viewport = window.editor.scroller().clientHeight
			return window.editor.scrollThrough(Math.round(viewport * 2.5))
		})
		expect(run.frames).toBeGreaterThan(100)
		expect(run.excess).toBe(0)
		expect(run.maxElements).toBeLessThanOrEqual(2500)

		// 3: the scene with the caret stays mounted 60,000 px away, and typing goes into it.
		const pinned = 'scene-3-2'
		await jump(page, pinned, 10)
		await page.keyboard.type('abc')
		await page.evaluate(() => {
			window.editor.scroller().scrollTop += 60_000
		})
		await frames(page, 5)
		expect(await page.evaluate(() => window.editor.visible())).not.toContain(pinned)
		expect(await page.evaluate(() => window.editor.mounted())).toContain(pinned)
		await page.keyboard.type('def')
		expect((await textOf(page, pinned)).slice(10, 16)).toBe('abcdef')

		// 3: a scene with an active composition stays mounted (Chromium drives the IME).
		if (browserName === 'chromium') {
			const composing = 'scene-8-1'
			await jump(page, composing, 5)
			const cdp = await page.context().newCDPSession(page)
			await cdp.send('Input.imeSetComposition', {
				text: 'にほ',
				selectionStart: 2,
				selectionEnd: 2,
			})
			await page.evaluate(() => {
				window.editor.scroller().scrollTop += 60_000
			})
			await frames(page, 5)
			expect(await page.evaluate(() => window.editor.mounted())).toContain(composing)
			await cdp.send('Input.insertText', { text: '日本' })
			await frames(page, 2)
			expect((await textOf(page, composing)).slice(5, 7)).toBe('日本')
		}

		// 5: after a width change, the block first in the viewport is still first.
		await jump(page, 'scene-60-2', 200)
		await page.evaluate(() => {
			window.editor.scroller().scrollTop += 137
		})
		await frames(page, 5)
		for (const width of ['300px', '']) {
			const text = await page.evaluate(() => window.editor.markFirstBlock())
			expect(text.length).toBeGreaterThan(0)
			await page.evaluate((width) => {
				;(document.getElementById('host') as HTMLElement).style.width = width
			}, width)
			await frames(page, 5)
			expect(
				await page.evaluate(() => window.editor.firstBlockIsMarked()),
				await page.evaluate(() => window.editor.describeFirstBlock()),
			).toBe(true)
		}
	})
}

test('6-10: commands, decorations, outside edits, undo and structure changes', async ({ page }) => {
	test.setTimeout(180_000)
	await openFixture(page)
	const mod = (await usesCommand(page)) ? 'Meta' : 'Control'
	const editorOf = (sceneId: string) =>
		page.locator(`.slot[data-scene-id="${sceneId}"] > .ProseMirror`)

	// 6: each command changes the document; formatState follows the selection.
	const scene = 'scene-2-1'
	const start = (await textOf(page, scene)).slice(0, 5)
	await page.evaluate(
		(sceneId) =>
			window.editor.pane.jumpTo(
				{ sceneId, offset: 0 },
				{ select: { from: { sceneId, offset: 0 }, to: { sceneId, offset: 5 } } },
			),
		scene,
	)
	const run = (command: string) =>
		page.evaluate((command) => window.editor.pane.run(command as never), command)
	const format = () => page.evaluate(() => window.editor.pane.formatState())
	for (const [command, tag, mark] of [
		['toggleStrong', 'strong', 'strong'],
		['toggleEm', 'em', 'em'],
		['toggleUnderline', 'u', 'underline'],
		['toggleStrike', 's', 'strike'],
	] as const) {
		expect(await run(command)).toBe(true)
		await expect(editorOf(scene).locator(`p:first-child ${tag}`).first()).toHaveText(start)
		expect((await format()).marks[mark]).toBe(true)
	}
	// The shortcut does the same as the command.
	await page.keyboard.press(`${mod}+b`)
	expect((await format()).marks.strong).toBe(false)
	await expect(editorOf(scene).locator('p:first-child strong')).toHaveCount(0)

	for (const [command, selector, block] of [
		['setHeading1', 'h3', 'heading1'],
		['setHeading2', 'h4', 'heading2'],
		['setHeading3', 'h5', 'heading3'],
		['toggleBlockquote', 'blockquote', 'blockquote'],
		['setParagraph', 'p', 'paragraph'],
	] as const) {
		expect(await run(command)).toBe(true)
		await expect(editorOf(scene).locator(`> ${selector}`).first()).toContainText(start)
		expect((await format()).block).toBe(block)
	}
	const breaks = await editorOf(scene).locator('hr').count()
	expect(await run('insertSceneBreak')).toBe(true)
	await expect(editorOf(scene).locator('hr')).toHaveCount(breaks + 1)
	expect((await format()).canEdit).toBe(true)

	// 7: highlights in a mounted scene, and in a scene mounted afterwards.
	const far = 'scene-140-1'
	expect(await page.evaluate((id) => window.editor.mounted().includes(id), far)).toBe(false)
	const farText = await textOf(page, far)
	const nearText = await textOf(page, scene)
	await page.evaluate(
		({ near, far }) =>
			window.editor.pane.setDecorations(
				'test',
				'test-highlight',
				new Map([
					[near, [{ start: 20, end: 24 }]],
					[far, [{ start: 2, end: 6 }]],
				]),
			),
		{ near: scene, far },
	)
	await expect(editorOf(scene).locator('.test-highlight')).toHaveText(nearText.slice(20, 24))
	await jump(page, far, 0)
	await expect(editorOf(far).locator('.test-highlight')).toHaveText(farText.slice(2, 6))

	// 8: SceneStore.apply on a mounted scene updates the visible text.
	await page.evaluate((id) => window.editor.insertAtStart(id, 'Outside. '), far)
	await expect(editorOf(far).locator('> :first-child')).toContainText('Outside. ')

	// 9: undo after typing in two scenes reverts the newer change and scrolls it into view.
	const first = 'scene-10-1'
	const second = 'scene-90-1'
	const firstBefore = await textOf(page, first)
	const secondBefore = await textOf(page, second)
	await jump(page, first, 0)
	await page.keyboard.type('AAA ')
	await jump(page, second, 0)
	await page.keyboard.type('BBB ')
	await page.evaluate(() => {
		window.editor.scroller().scrollTop -= 20_000
	})
	await frames(page)
	await page.keyboard.press(`${mod}+z`)
	await expect.poll(() => textOf(page, second)).toBe(secondBefore)
	expect(await textOf(page, first)).toBe(`AAA ${firstBefore}`)
	await expect
		.poll(() => page.evaluate(() => window.editor.caret()))
		.toEqual({
			sceneId: second,
			inView: true,
			focused: true,
		})
	await page.keyboard.press(`${mod}+z`)
	await expect.poll(() => textOf(page, first)).toBe(firstBefore)
	await expect
		.poll(() => page.evaluate(() => window.editor.caret()))
		.toEqual({
			sceneId: first,
			inView: true,
			focused: true,
		})
	await page.keyboard.press(`${mod}+Shift+z`)
	await expect.poll(() => textOf(page, first)).toBe(`AAA ${firstBefore}`)

	// 10: trash, create and move through ProjectStore; a mounted scene that did not move keeps
	// its DOM node.
	await jump(page, 'scene-1-1', 0)
	const kept = 'scene-1-1'
	expect(await page.evaluate((id) => window.editor.mounted().includes(id), kept)).toBe(true)
	await page.evaluate((id) => {
		;(window.editor.slotOf(id)?.firstElementChild as unknown as { kept: boolean }).kept = true
	}, kept)
	const created = await page.evaluate(async () => {
		const store = window.editor.project.store
		await store.trash('scene-1-2')
		const row = await store.createScene('chapter-1', 'scene-1-1', { title: 'A new scene' })
		await store.move('scene-1-3', 'chapter-2', null)
		return row.id
	})
	await expect(page.locator('.slot[data-scene-id="scene-1-2"]')).toHaveCount(0)
	const order = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('.slot, .folder-title')]
			.slice(0, 8)
			.map((el) => el.dataset.sceneId ?? el.dataset.nodeId),
	)
	expect(order).toEqual([
		'chapter-1',
		'scene-1-1',
		created,
		'scene-1-4',
		FIXTURE.bigSceneId,
		'chapter-2',
		'scene-1-3',
		'scene-2-1',
	])
	expect(
		await page.evaluate(
			(id) => (window.editor.slotOf(id)?.firstElementChild as unknown as { kept?: boolean })?.kept,
			kept,
		),
	).toBe(true)
	await expect(page.locator(`.slot[data-scene-id="${created}"]`)).toHaveAttribute(
		'aria-label',
		'Chapter 1, A new scene, Scene 2 of 601',
	)

	// Focusing an unmounted slot mounts it (feed navigation).
	const unvisited = 'scene-130-2'
	await page.evaluate((id) => window.editor.slotOf(id)?.focus({ preventScroll: true }), unvisited)
	await expect(editorOf(unvisited)).toHaveCount(1)
})
