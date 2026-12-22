// Word targets (docs/specs/12-word-targets.md, criteria 1 to 3 and 6 to 8) on the project screen.
// Each test imports a plain-text file of 400 words: an imported project has no daily_words row, so
// its day starts at 400 (the counter's start is the stored total until the day's first compaction).
import type { Page } from '@playwright/test'
import { expect, test } from '../persistent-context'
import { desktop, phone } from '../viewports'
import { expectLibrary, expectProjectOpen } from './app'
import { expectNoA11yViolations } from './axe'
import { openPreview, text } from './import-steps'

const words = (prefix: string, n: number) =>
	Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join(' ')

// Three paragraphs: 355, 25 and 20 words.
const BOOK = `${words('a', 355)}\n\n${words('b', 25)}\n\n${words('c', 20)}\n`

async function importBook(page: Page) {
	await page.goto('./')
	await expectLibrary(page)
	const dialog = await openPreview(page, text('targets.txt', BOOK))
	await dialog.getByRole('button', { name: 'Create project' }).click()
	await expectProjectOpen(page, 'targets')
}

/** n formatted as the page formats counts. */
const fmt = (page: Page, n: number) => page.evaluate((n) => new Intl.NumberFormat().format(n), n)

const indicator = (page: Page) => page.getByRole('button', { name: /^Word targets:/ })

async function setTargets(page: Page, targets: { words?: string; daily?: string }) {
	await indicator(page).click()
	const dialog = page.getByRole('dialog', { name: 'Word targets' })
	await expect(dialog).toBeVisible()
	if (targets.words !== undefined)
		await dialog.getByRole('textbox', { name: 'Manuscript target' }).fill(targets.words)
	if (targets.daily !== undefined)
		await dialog.getByRole('textbox', { name: 'Daily target' }).fill(targets.daily)
	await dialog.getByRole('button', { name: 'Save' }).click()
	await expect(dialog).toBeHidden()
}

const paragraph = (page: Page, n: number) => page.locator('.slot > .ProseMirror > p').nth(n)

test.describe('desktop', () => {
	test.use(desktop)

	test('1: a manuscript target of 1,000 on 400 words shows 400 / 1,000 and a bar at 40 percent, after reopening too', async ({
		page,
	}) => {
		await importBook(page)
		await expect(indicator(page)).toHaveText('Word targets: 400 words')
		await expect(page.getByRole('progressbar')).toHaveCount(0)
		await setTargets(page, { words: '1000' })
		const shown = `400 / ${await fmt(page, 1000)}`
		await expect(indicator(page)).toHaveText(`Word targets: ${shown}`)
		const bar = page.getByRole('progressbar', { name: 'Manuscript target' })
		await expect(bar).toHaveAttribute('aria-valuenow', '400')
		await expect(bar).toHaveAttribute('aria-valuemax', '1000')
		await expect(bar).toHaveAttribute('aria-valuetext', `400 of ${await fmt(page, 1000)} words`)
		const share = await bar.evaluate((el) => {
			const fill = el.firstElementChild as HTMLElement
			return fill.getBoundingClientRect().width / el.getBoundingClientRect().width
		})
		expect(share).toBeCloseTo(0.4, 2)

		await page.reload()
		await expectProjectOpen(page, 'targets')
		await expect(indicator(page)).toHaveText(`Word targets: ${shown}`)
	})

	test("2: typing ten words raises the manuscript count and today's count by ten within one second", async ({
		page,
	}) => {
		await importBook(page)
		await setTargets(page, { words: '1000', daily: '500' })
		await expect(indicator(page)).toHaveText(
			`Word targets: 400 / ${await fmt(page, 1000)}, 0 / 500 today`,
		)
		await paragraph(page, 2).click()
		await page.keyboard.press('End')
		await page.keyboard.type(' one two three four five six seven eight nine ten')
		await expect(indicator(page)).toHaveText(
			`Word targets: 410 / ${await fmt(page, 1000)}, 10 / 500 today`,
			{ timeout: 1000 },
		)
		await expect(page.getByRole('progressbar', { name: 'Daily target' })).toHaveAttribute(
			'aria-valuenow',
			'10',
		)
	})

	test('3: deleting 20 words on a day that started at 400 shows -20 today', async ({ page }) => {
		await importBook(page)
		await setTargets(page, { daily: '1000' })
		await paragraph(page, 2).click({ clickCount: 3 })
		await expect(indicator(page)).toHaveText('Word targets: 20 words selected')
		await page.keyboard.press('Backspace')
		const minus20 = await fmt(page, -20)
		await expect(indicator(page)).toHaveText(
			`Word targets: 380 words, ${minus20} / ${await fmt(page, 1000)} today`,
		)
		const bar = page.getByRole('progressbar', { name: 'Daily target' })
		await expect(bar).toHaveAttribute('aria-valuenow', '0')
		await expect(bar).toHaveAttribute(
			'aria-valuetext',
			`${minus20} of ${await fmt(page, 1000)} words today`,
		)
	})

	test('6: selecting a 25-word passage shows "25 words selected"', async ({ page }) => {
		await importBook(page)
		await paragraph(page, 1).click({ clickCount: 3 })
		await expect(indicator(page)).toHaveText('Word targets: 25 words selected')
		await page.keyboard.press('ArrowRight')
		await expect(indicator(page)).toHaveText('Word targets: 400 words')
	})

	test('7: clearing both fields removes the bars and the today text', async ({ page }) => {
		await importBook(page)
		await setTargets(page, { words: '1000', daily: '500' })
		await expect(page.getByRole('progressbar')).toHaveCount(2)
		await expect(indicator(page)).toContainText('today')
		await setTargets(page, { words: '', daily: '' })
		await expect(page.getByRole('progressbar')).toHaveCount(0)
		await expect(indicator(page)).toHaveText('Word targets: 400 words')
	})

	test('reaching a target is announced once, and an invalid target is refused', async ({
		page,
	}) => {
		await importBook(page)
		await indicator(page).click()
		const dialog = page.getByRole('dialog', { name: 'Word targets' })
		await dialog.getByRole('textbox', { name: 'Manuscript target' }).fill('12.5')
		await dialog.getByRole('button', { name: 'Save' }).click()
		await expect(dialog.getByRole('alert')).toHaveText(
			'Enter a whole number of words above zero, or leave the field empty.',
		)
		await expect(dialog.getByRole('textbox', { name: 'Manuscript target' })).toHaveAttribute(
			'aria-invalid',
			'true',
		)
		await dialog.getByRole('textbox', { name: 'Manuscript target' }).fill('402')
		await dialog.getByRole('button', { name: 'Save' }).click()
		await expect(dialog).toBeHidden()

		const live = page.locator('.fj-targets [aria-live="polite"]')
		await expect(live).toHaveText('')
		await paragraph(page, 2).click()
		await page.keyboard.press('End')
		await page.keyboard.type(' one two')
		await expect(live).toHaveText('Manuscript target reached: 402 words.')
		await expect(page.locator('.fj-targets__bar--reached')).toHaveCount(1)
	})

	test('8: no axe violations with the indicator and with the dialog open', async ({ page }) => {
		await importBook(page)
		await setTargets(page, { words: '1000', daily: '500' })
		await expectNoA11yViolations(page)
		await indicator(page).click()
		await expect(page.getByRole('dialog', { name: 'Word targets' })).toBeVisible()
		await expectNoA11yViolations(page)
	})
})

test.describe('phone', () => {
	test.use(phone)

	test('8: the narrow indicator is the count and the bars; the dialog shows the rest; no axe violations', async ({
		page,
	}) => {
		await importBook(page)
		await setTargets(page, { words: '1000', daily: '500' })
		await expect(indicator(page)).toHaveText('Word targets: 400')
		await expect(page.getByRole('progressbar')).toHaveCount(2)
		await expectNoA11yViolations(page)
		await indicator(page).click()
		const dialog = page.getByRole('dialog', { name: 'Word targets' })
		await expect(dialog.getByRole('listitem')).toHaveText([
			`Manuscript: 400 of ${await fmt(page, 1000)} words`,
			'Today: 0 of 500 words',
		])
		await expectNoA11yViolations(page)
		await dialog.getByRole('button', { name: 'Cancel' }).click()

		await page.setViewportSize({ width: 320, height: 640 })
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
		)
		expect(overflow).toBeLessThanOrEqual(0)
	})

	for (const width of [375, 390]) {
		test(`a selection at ${width} px shows the highlighted count, read out as words selected, without growing the top bar`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 844 })
			await importBook(page)
			await setTargets(page, { words: '1000', daily: '500' })
			const bar = page.locator('.fj-topbar')
			const height = await bar.evaluate((el) => el.getBoundingClientRect().height)
			// A DOM selection over the 25-word paragraph, as a long press then handle drag leaves it.
			await paragraph(page, 1).evaluate((p) => {
				const range = document.createRange()
				range.selectNodeContents(p)
				const selection = getSelection()
				selection?.removeAllRanges()
				selection?.addRange(range)
			})
			await expect(indicator(page)).toHaveAccessibleName('Word targets: 25 words selected')
			await expect(page.locator('.fj-targets__count--selection')).toHaveText('25')
			expect(await bar.evaluate((el) => el.getBoundingClientRect().height)).toBe(height)
			await expectNoA11yViolations(page)
		})
	}
})
