// Steps the library and project tests share.
import { expect, type Page } from '@playwright/test'

export const WAITING =
	'This project is open in another tab or window. It will open here when you close it there.'

/** Creates a project from the library (the page must show it) and waits until it is open. */
export async function createProject(page: Page, title: string, lang?: string): Promise<void> {
	await page.getByRole('button', { name: 'New project' }).click()
	const dialog = page.getByRole('dialog', { name: 'New project' })
	await dialog.getByRole('textbox', { name: 'Title' }).fill(title)
	if (lang) await dialog.getByRole('combobox', { name: 'Language' }).selectOption(lang)
	await dialog.getByRole('button', { name: 'Create' }).click()
	await expectProjectOpen(page, title)
}

export async function expectProjectOpen(page: Page, title: string): Promise<void> {
	await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
	await expect(page.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible()
}

export async function expectLibrary(page: Page): Promise<void> {
	await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible()
	await expect(page.getByText('Loading projects…')).toBeHidden()
}

/** How many project directories the origin's storage holds. */
export function storedProjects(page: Page): Promise<number> {
	return page.evaluate(async () => {
		try {
			const root = await navigator.storage.getDirectory()
			const app = await root.getDirectoryHandle('fjader')
			const projects = await app.getDirectoryHandle('projects')
			let count = 0
			for await (const _ of (projects as unknown as { keys(): AsyncIterable<string> }).keys()) {
				count++
			}
			return count
		} catch {
			return 0
		}
	})
}

/** True when the page's shortcuts use Command (Mod) rather than Control. */
export function usesCommand(page: Page): Promise<boolean> {
	return page.evaluate(() => {
		const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
		return /mac|iphone|ipad|ipod|ios/i.test(nav.userAgentData?.platform ?? nav.platform ?? '')
	})
}
