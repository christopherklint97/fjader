// Steps the import tests share: choosing a file in the import dialog, and reading what a project
// holds from the storage harness (built by `bun run build:harness`).
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'

export const HARNESS_BUILT = existsSync(
	path.join(import.meta.dirname, '..', '..', 'dist-harness', 'storage.html'),
)

export interface FileInput {
	name: string
	mimeType: string
	buffer: Buffer
}

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export const docx = (name: string, bytes: Uint8Array): FileInput => ({
	name,
	mimeType: DOCX_MIME,
	buffer: Buffer.from(bytes),
})

export const text = (name: string, content: string, mimeType = 'text/plain'): FileInput => ({
	name,
	mimeType,
	buffer: Buffer.from(content),
})

/** Clicks `trigger` (which opens the file picker) and answers the picker with `file`. */
/** `file` is a path for anything over a few MB: Playwright refuses buffers over 50 MB, and builds a
 * buffer's File in the page, on the main thread. */
export async function choose(
	page: Page,
	trigger: Locator,
	file: FileInput | string,
): Promise<void> {
	const chooser = page.waitForEvent('filechooser')
	await trigger.click()
	await (await chooser).setFiles(file)
}

/** Opens the import dialog from the library and waits for its preview. */
export async function openPreview(
	page: Page,
	file: FileInput | string,
	timeout = 30_000,
): Promise<Locator> {
	await choose(page, page.getByRole('button', { name: 'Import', exact: true }), file)
	const dialog = page.getByRole('dialog', { name: 'Import' })
	await dialog.locator('.fj-import__summary, [role="alert"]').first().waitFor({ timeout })
	return dialog
}

export interface StoredNode {
	id: string
	parentId: string | null
	ord: string
	kind: 'folder' | 'scene'
	title: string
	updatedAt: number
	words: number
	trashedAt: number | null
}

export interface StoredProject {
	id: string
	title: string
	changedSinceBackup: boolean
	/** The live tree in order, depth first. */
	tree: StoredNode[]
	/** Scene id to the scene's document as JSON. */
	docs: Record<string, { type: string; content?: JsonNode[] }>
}

export interface JsonNode {
	type: string
	attrs?: Record<string, unknown>
	text?: string
	marks?: { type: string }[]
	content?: JsonNode[]
}

/** The projects in storage, read through the harness page (which replaces the current page, so
 * that the app lets go of the project). */
export async function readProjects(page: Page): Promise<StoredProject[]> {
	await page.goto('./harness/storage.html')
	await page.waitForFunction(() => window.harness?.ready === true)
	return page.evaluate(async () => {
		const h = window.harness
		const result: StoredProject[] = []
		for (const info of await h.listProjects()) {
			const client = h.createStorageClient()
			const meta = await client.open({ projectId: info.id })
			const rows = (await client.loadTree()) as unknown as StoredNode[]
			const live = rows.filter((row) => row.trashedAt === null)
			const children = (parent: string | null) =>
				live.filter((row) => row.parentId === parent).sort((a, b) => (a.ord < b.ord ? -1 : 1))
			const tree: StoredNode[] = []
			const walk = (parent: string | null) => {
				for (const row of children(parent)) {
					tree.push(row)
					walk(row.id)
				}
			}
			walk(null)
			const scenes = tree.filter((row) => row.kind === 'scene').map((row) => row.id)
			const docs: StoredProject['docs'] = {}
			for (let i = 0; i < scenes.length; i += 50) {
				for (const doc of await client.openDocs(scenes.slice(i, i + 50))) {
					docs[doc.sceneId] = JSON.parse(h.docJson(doc))
				}
			}
			await client.close()
			result.push({
				id: info.id,
				title: meta.title,
				changedSinceBackup: meta.changedSinceBackup,
				tree,
				docs,
			})
		}
		return result
	})
}

/** The text of the paragraphs of a scene's JSON document. */
export const paragraphsOf = (doc: StoredProject['docs'][string] | undefined): string[] =>
	(doc?.content ?? [])
		.filter((node) => node.type === 'paragraph')
		.map((node) => (node.content ?? []).map((run) => run.text ?? '').join(''))
