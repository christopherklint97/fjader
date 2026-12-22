// Steps shared by the cross-scene editing tests (cross-scene.e2e.ts, cross-scene-edges.e2e.ts),
// through the editor harness page (tests/harness/editor.ts).
import type { Page } from '@playwright/test'

export interface Pos {
	sceneId: string
	offset: number
}

export async function openFixture(page: Page) {
	await page.goto('./harness/editor.html')
	await page.waitForFunction(() => window.editor?.ready === true)
	await page.evaluate(async () => {
		await window.editor.importFixture()
		await window.editor.open()
	})
	await page.waitForFunction(() => performance.getEntriesByName('fjader:caret-ready').length > 0)
}

export const jump = (page: Page, sceneId: string, offset: number) =>
	page.evaluate(
		({ sceneId, offset }) => window.editor.pane.jumpTo({ sceneId, offset }, { focus: true }),
		{ sceneId, offset },
	)

export const textOf = (page: Page, sceneId: string) =>
	page.evaluate((id) => window.editor.text(id), sceneId)

export const textsOf = (page: Page, ids: readonly string[]) =>
	Promise.all(ids.map((id) => textOf(page, id)))

export const selection = (page: Page) => page.evaluate(() => window.editor.pane.selection())
export const head = async (page: Page) => (await selection(page))?.head ?? null

export const setSelection = (page: Page, anchor: Pos, head: Pos) =>
	page.evaluate((sel) => window.editor.pane.setSelection(sel), { anchor, head })

export const frames = (page: Page, count = 3) =>
	page.evaluate(async (count) => {
		for (let i = 0; i < count; i++) await window.editor.frame()
	}, count)

export const manuscript = (page: Page) =>
	page.evaluate(() => [...window.editor.project.store.manuscript()])

/** `count` consecutive scenes from `after` on, each at most `words` words long. */
export const shortRun = (page: Page, count: number, after: string, words = 250) =>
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
