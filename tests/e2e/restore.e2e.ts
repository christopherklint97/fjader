// "Restore from backup" (docs/specs/04-project-state.md, criterion 13). The fixture backup is
// built by `bun run build:harness` into dist-harness/; the comparison runs on the storage harness
// page, which shares the app's origin and so its storage.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from '../persistent-context'
import { expectLibrary, storedProjects } from './app'

const ROOT = path.join(import.meta.dirname, '..', '..')
const FIXTURE = path.join(ROOT, 'dist-harness', 'fixture.fjader')
const UNRELATED = path.join(import.meta.dirname, 'files', 'unrelated.sqlite')
const NOT_BACKUP = 'This file is not a Fjäder backup.'
const NEWER = 'This backup was made with a newer version of Fjäder.'

test.skip(!existsSync(FIXTURE), 'needs the fixture: bun run build:harness')

async function restore(page: Page, file: string | { name: string; buffer: Buffer }) {
	const input = page.locator('input[type="file"]')
	if (typeof file === 'string') await input.setInputFiles(file)
	else await input.setInputFiles({ ...file, mimeType: 'application/octet-stream' })
}

test('13: restoring the fixture adds a separate project equal to it', async ({ page }) => {
	test.setTimeout(240_000)
	await page.goto('./')
	await expectLibrary(page)
	await restore(page, FIXTURE)
	await expect(page.locator('.fj-toasts')).toContainText('Restored “', { timeout: 120_000 })
	const project = page.locator('.fj-projects__open')
	await expect(project).toHaveCount(1)
	await expect(project.locator('.fj-projects__title')).toHaveText(
		/ \(restored \d{4}-\d{2}-\d{2}\)$/,
	)

	await page.goto('./harness/storage.html')
	await page.waitForFunction(() => window.harness?.ready === true)
	const result = await page.evaluate(async () => {
		const h = window.harness
		const [restored] = await h.listProjects()
		if (!restored) throw new Error('nothing was restored')
		const reference = h.harnessClient().client
		const referenceMeta = await reference.open({
			projectId: 'reference',
			importFrom: await h.fixture(),
			importTitle: 'Reference',
		})
		const mine = h.harnessClient().client
		const meta = await mine.open({ projectId: restored.id })
		// The tree's structure and fields; statistics and updatedAt are derived and may be
		// refreshed when a project closes (a compaction), so they are left out.
		const shape = (rows: Awaited<ReturnType<typeof mine.loadTree>>) =>
			[...rows]
				.sort((a, b) => (a.id < b.id ? -1 : 1))
				.map((n) =>
					JSON.stringify([
						n.id,
						n.parentId,
						n.ord,
						n.kind,
						n.title,
						n.synopsis,
						n.status,
						n.labels,
						n.createdAt,
						n.trashedAt,
					]),
				)
		const treeA = await reference.loadTree()
		const treeB = await mine.loadTree()
		const scenes = treeA.filter((n) => n.kind === 'scene').map((n) => n.id)
		let differing = 0
		for (let i = 0; i < scenes.length; i += 50) {
			const batch = scenes.slice(i, i + 50)
			const [a, b] = await Promise.all([reference.openDocs(batch), mine.openDocs(batch)])
			a.forEach((doc, j) => {
				const other = b[j]
				if (!other || h.storedText(doc) !== h.storedText(other)) differing++
			})
			for (const id of batch) {
				reference.closeDoc(id)
				mine.closeDoc(id)
			}
		}
		await reference.close()
		await mine.close()
		return {
			id: restored.id,
			metaId: meta.projectId,
			title: meta.title,
			listedTitle: restored.title,
			lastBackupAt: meta.lastBackupAt,
			referenceLastBackupAt: referenceMeta.lastBackupAt,
			changed: meta.changedSinceBackup,
			referenceChanged: referenceMeta.changedSinceBackup,
			rows: treeA.length,
			treeDiff: (() => {
				const a = shape(treeA)
				const b = shape(treeB)
				const k = a.findIndex((row, n) => row !== b[n])
				return k < 0 && a.length === b.length ? null : [a[k] ?? null, b[k] ?? null]
			})(),
			scenes: scenes.length,
			differing,
		}
	})
	expect(result.metaId).toBe(result.id)
	expect(result.id).not.toBe('reference')
	expect(result.title).toBe(result.listedTitle)
	expect(result.title).toMatch(/ \(restored \d{4}-\d{2}-\d{2}\)$/)
	expect(result.treeDiff).toBeNull()
	expect(result.scenes).toBeGreaterThan(600)
	expect(result.differing).toBe(0)
	// The backup date stored in the file is kept, and the new name is not a change since it.
	expect(result.lastBackupAt).toBe(result.referenceLastBackupAt)
	expect(result.changed).toBe(result.referenceChanged)
})

test('13: files that are not backups, or are from a newer version, are refused and add nothing', async ({
	page,
}) => {
	test.setTimeout(120_000)
	const fixture = readFileSync(FIXTURE)
	const newer = Buffer.from(fixture)
	// PRAGMA user_version, the schema version, is the big-endian integer at offset 60.
	newer.writeUInt32BE(999, 60)
	const cases = [
		{
			file: { name: 'notes.fjader', buffer: Buffer.from('Chapter one\n\nIt was late.\n') },
			message: NOT_BACKUP,
		},
		{ file: { name: 'cut.fjader', buffer: fixture.subarray(0, 256 * 1024) }, message: NOT_BACKUP },
		{ file: UNRELATED, message: NOT_BACKUP },
		{ file: { name: 'future.fjader', buffer: newer }, message: NEWER },
	]
	await page.goto('./')
	await expectLibrary(page)
	for (const { file, message } of cases) {
		await restore(page, file)
		await expect(page.getByRole('alert')).toHaveText(message)
		await expect(page.getByText('No projects yet.')).toBeVisible()
		expect(await storedProjects(page)).toBe(0)
		// Clear the message, so that the next case shows its own.
		await page.reload()
		await expectLibrary(page)
	}
})
