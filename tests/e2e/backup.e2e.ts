// Backups (docs/specs/13-backup.md, "Acceptance criteria" 1 to 5, 8 and 12 to 14) and the raw
// project file of the storage error screens. The fixture is built by `bun run build:harness`;
// the storage checks run on the storage harness page, which shares the app's origin.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Download, Page } from '@playwright/test'
import { FIXTURE } from '../perf/fixture-shape'
import { expect, test } from '../persistent-context'
import { desktop } from '../viewports'
import { expectLibrary } from './app'
import { expectNoA11yViolations } from './axe'
import { importFixture } from './export-fixture'

const ROOT = path.join(import.meta.dirname, '..', '..')
const FIXTURE_FILE = path.join(ROOT, 'dist-harness', 'fixture.fjader')
const CHECKER = path.join(import.meta.dirname, 'check-sqlite.ts')

test.skip(!existsSync(FIXTURE_FILE), 'needs the fixture: bun run build:harness')

interface Checked {
	integrity: string
	userVersion: number
	walMode: boolean
	rows: Record<string, number>
	meta: Record<string, unknown>
	extra: string[]
}

/** Criterion 2's reader: Bun's SQLite, on the file alone. */
async function checkWithBun(download: Download): Promise<Checked> {
	const out = execFileSync('bun', [CHECKER, await download.path()], { encoding: 'utf8' })
	return JSON.parse(out) as Checked
}

async function harnessPage(page: Page): Promise<void> {
	await page.goto('./harness/storage.html')
	await page.waitForFunction(() => window.harness?.ready === true)
}

/** A "Size" cell's bytes and a "Last backup" cell's text, for the row of this title. */
async function settingsRow(dialog: ReturnType<Page['getByRole']>, title: string | RegExp) {
	const row = dialog
		.getByRole('row')
		.filter({ has: dialog.page().getByRole('rowheader', { name: title }) })
	await expect(row.locator('[data-bytes]')).toHaveCount(1)
	return {
		row,
		bytes: Number(await row.locator('[data-bytes]').getAttribute('data-bytes')),
		lastBackup: row.locator('.fj-settings__backup'),
	}
}

/** The database's size as stored: the pool file of /project.db, less the pool's 4096-byte
 * header, read while no worker holds the project. */
async function storedSize(page: Page, projectId: string): Promise<number> {
	await harnessPage(page)
	const files = await page.evaluate((id) => window.harness.dbFiles(id), projectId)
	const main = files.find((f) => f.name === '/project.db')
	if (!main) throw new Error(`no database file for ${projectId}`)
	return main.size - 4096
}

test.describe('backup round trip', () => {
	test('1: export, delete, restore: tree, text and marks, snapshots and bookmarks are equal', async ({
		page,
	}) => {
		test.setTimeout(300_000)
		await importFixture(page)
		await harnessPage(page)
		const result = await page.evaluate(async (id) => {
			const h = window.harness
			const original = h.harnessClient()
			await original.client.open({ projectId: id })
			const tree = await original.client.loadTree()
			const scenes = tree.filter((n) => n.kind === 'scene').map((n) => n.id)
			// Packages 10 and 11 add no handlers yet: the rows are written directly.
			for (let i = 0; i < 3; i++) {
				await original.sql(
					'INSERT INTO snapshot (id, scene_id, created_at, kind, name, words, bytes, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
					[
						`snap-${i}`,
						scenes[i],
						1000 + i,
						'manual',
						`Snapshot ${i}`,
						10,
						3,
						new Uint8Array([1, 2, i]),
					],
				)
			}
			for (let i = 0; i < 2; i++) {
				await original.sql(
					'INSERT INTO bookmark (id, scene_id, offset, label, created_at) VALUES (?, ?, ?, ?, ?)',
					[`mark-${i}`, scenes[i], 5 + i, `Mark ${i}`, 2000 + i],
				)
			}
			type Client = typeof original.client
			const shape = (rows: Awaited<ReturnType<Client['loadTree']>>) =>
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
			async function docs(client: Client): Promise<string[]> {
				const out: string[] = []
				for (let i = 0; i < scenes.length; i += 50) {
					const batch = scenes.slice(i, i + 50)
					for (const doc of await client.openDocs(batch)) out.push(h.docJson(doc))
					for (const sceneId of batch) client.closeDoc(sceneId)
				}
				return out
			}
			const rows = (sql: (q: string) => Promise<unknown[][]>) =>
				Promise.all([
					sql(
						'SELECT id, scene_id, created_at, kind, name, words, bytes, hex(state) FROM snapshot ORDER BY id',
					),
					sql('SELECT id, scene_id, offset, label, created_at FROM bookmark ORDER BY id'),
				])
			const before = {
				tree: shape(tree),
				docs: await docs(original.client),
				rows: await rows((q) => original.sql(q)),
			}
			const backup = await original.client.exportBackup()
			// The stored bytes of every document, as exported (the export compacts first): equal
			// bytes carry the marks and everything else the editor's documents hold.
			const bytes = (sql: (q: string) => Promise<unknown[][]>) =>
				Promise.all([
					sql('SELECT scene_id, seq, hex(state) FROM doc_state ORDER BY scene_id'),
					sql('SELECT scene_id, seq, at, hex(bytes) FROM doc_update ORDER BY scene_id, seq'),
				]).then((r) => JSON.stringify(r))
			const exported = await bytes((q) => original.sql(q))
			await original.client.close()
			await h.deleteProject(id)
			const gone = !(await h.listProjects()).some((p) => p.id === id)

			const restoredId = h.newProjectId()
			const restored = h.harnessClient()
			const meta = await restored.client.open({ projectId: restoredId, importFrom: backup.bytes })
			const after = {
				tree: shape(await restored.client.loadTree()),
				docs: await docs(restored.client),
				rows: await rows((q) => restored.sql(q)),
			}
			const bytesEqual = (await bytes((q) => restored.sql(q))) === exported
			await restored.client.close()
			return {
				gone,
				id: meta.projectId,
				scenes: scenes.length,
				treeEqual: JSON.stringify(after.tree) === JSON.stringify(before.tree),
				differing: before.docs.filter((d, i) => d !== after.docs[i]).length,
				bytesEqual,
				before: before.rows,
				after: after.rows,
			}
		}, FIXTURE.projectId)
		expect(result.gone).toBe(true)
		expect(result.id).not.toBe(FIXTURE.projectId)
		expect(result.scenes).toBeGreaterThan(600)
		expect(result.treeEqual).toBe(true)
		expect(result.differing).toBe(0)
		expect(result.bytesEqual).toBe(true)
		expect(result.before[0]).toHaveLength(3)
		expect(result.before[1]).toHaveLength(2)
		expect(result.after).toEqual(result.before)
	})

	test('3, 4: text typed just before and during the export is in the file, which restores', async ({
		page,
	}) => {
		test.setTimeout(120_000)
		await harnessPage(page)
		const result = await page.evaluate(async () => {
			const h = window.harness
			const s = await h.session(h.newProjectId(), { create: 'Typed', seed: 7 })
			// The scene as created: the text after n changes is a Typist's from there.
			const [initial] = await s.client.openDocs([s.sceneId])
			const textAfter = (n: number) => {
				const typist = new h.Typist(s.sceneId, initial ?? null, 7)
				for (let i = 0; i < n; i++) typist.next()
				return typist.text()
			}
			await s.durable(s.type(100))
			// Typed and sent, not yet durable: well within 250 ms of the export.
			const before = s.type(5)
			const typing = setInterval(() => s.type(1), 5)
			const backup = await s.client.exportBackup()
			clearInterval(typing)
			const typed = s.typist.seq
			await s.durable(typed)
			await s.client.close()

			const restored = h.createStorageClient()
			await restored.open({ projectId: h.newProjectId(), importFrom: backup.bytes })
			const [doc] = await restored.openDocs([s.sceneId])
			const text = doc ? h.storedText(doc) : null
			const lastSeq = doc?.lastSeq ?? -1
			await restored.close()
			// The file holds the changes up to some point at or after the export was chosen.
			let found = -1
			for (let n = before; n <= typed; n++) {
				if (textAfter(n) === text) {
					found = n
					break
				}
			}
			return { before, typed, found, lastSeq }
		})
		expect(result.typed).toBeGreaterThan(result.before)
		expect(result, JSON.stringify(result)).toMatchObject({ found: result.lastSeq })
		expect(result.found).toBeGreaterThanOrEqual(result.before)
	})
})

test('the raw file of a project whose tab ended without closing it holds its committed changes', async ({
	page,
}) => {
	test.setTimeout(120_000)
	await harnessPage(page)
	const id = await page.evaluate(() => window.harness.newProjectId())
	// Another tab types into the project and ends without closing it: its last commits are in
	// the write-ahead log only.
	const other = await page.context().newPage()
	await harnessPage(other)
	const expected = await other.evaluate(async (id) => {
		const h = window.harness
		const s = await h.session(id, { create: 'Left open', seed: 9 })
		await s.sql('PRAGMA wal_autocheckpoint = 0')
		await s.durable(s.type(30))
		return { sceneId: s.sceneId, text: s.typist.text() }
	}, id)
	// While that tab has it, the read is refused at once rather than waiting.
	const refused = await page.evaluate(async (id) => {
		const started = performance.now()
		const code = await window.harness
			.createStorageClient()
			.projectFile(id)
			.then(
				() => 'read',
				(e: { code?: string }) => e.code,
			)
		return { code, ms: performance.now() - started }
	}, id)
	expect(refused.code).toBe('io')
	expect(refused.ms).toBeLessThan(5000)
	await other.close()

	const result = await page.evaluate(
		async ({ id, sceneId }) => {
			const h = window.harness
			// The ended tab's worker lets go of the files shortly after the tab closes.
			let bytes: Uint8Array | null = null
			for (let i = 0; i < 50 && !bytes; i++) {
				bytes = await h
					.createStorageClient()
					.projectFile(id)
					.catch(() => null)
				if (!bytes) await new Promise((r) => setTimeout(r, 200))
			}
			if (!bytes) throw new Error('the file could not be read')
			let wal = -1
			for (let i = 0; i < 50 && wal < 0; i++) {
				const files = await h.dbFiles(id).catch(() => null)
				if (files) wal = files.find((f) => f.name === '/project.db-wal')?.size ?? 0
				else await new Promise((r) => setTimeout(r, 200))
			}
			const restored = h.createStorageClient()
			await restored.open({ projectId: h.newProjectId(), importFrom: bytes })
			const [doc] = await restored.openDocs([sceneId])
			await restored.close()
			return { wal, lastSeq: doc?.lastSeq ?? -1, text: doc ? h.storedText(doc) : null }
		},
		{ id, sceneId: expected.sceneId },
	)
	// The log held the changes (pool files have a 4096-byte header), and the file carries them.
	expect(result.wal).toBeGreaterThan(4096)
	expect(result.lastSeq).toBe(30)
	expect(result.text).toBe(expected.text)
})

test('11: moving, renaming and adding scenes after a backup each mark the project changed', async ({
	page,
}) => {
	test.setTimeout(60_000)
	await harnessPage(page)
	const result = await page.evaluate(async () => {
		const h = window.harness
		const s = await h.session(h.newProjectId(), { create: 'Changes' })
		const client = s.client
		const scene = (await client.loadTree()).find((n) => n.id === s.sceneId)
		if (!scene) throw new Error('no scene')
		async function after(change: () => Promise<void>): Promise<[boolean, boolean]> {
			const backup = await client.exportBackup()
			await client.markBackedUp({ exportedAt: backup.exportedAt, token: backup.token })
			const clean = (await client.getMeta()).changedSinceBackup
			await change()
			return [clean, (await client.getMeta()).changedSinceBackup]
		}
		const results = {
			move: await after(() => client.moveNode(scene.id, scene.parentId, `${scene.ord}V`)),
			rename: await after(() => client.updateNode(scene.id, { title: 'Renamed' })),
			// importNodes, the path of "Add to project", is createNodes in one transaction.
			add: await after(() =>
				client.createNodes([
					{
						...scene,
						id: crypto.randomUUID(),
						title: 'Imported',
						ord: `${scene.ord}W`,
						createdAt: Date.now(),
					},
				]),
			),
		}
		await client.close()
		return results
	})
	expect(result).toEqual({ move: [false, true], rename: [false, true], add: [false, true] })
})

test.describe('the app', () => {
	test.use(desktop)

	test('2, 5, 8, 12, 13, 14: export from the menu, the file, storage settings, restore', async ({
		page,
	}) => {
		test.setTimeout(300_000)
		// 12: the estimate is never shown. A value no project has, to look for.
		await page.addInitScript(() => {
			navigator.storage.estimate = async () => ({ usage: 987_654_321, quota: 2 ** 40 })
		})
		await importFixture(page)
		await harnessPage(page)
		const schemaVersion = await page.evaluate(async (id) => {
			const client = window.harness.createStorageClient()
			await client.open({ projectId: id })
			const { schemaVersion } = await client.stats()
			await client.close()
			return schemaVersion
		}, FIXTURE.projectId)

		await page.goto(`./#/p/${FIXTURE.projectId}`)
		await page.getByRole('heading', { level: 1, name: FIXTURE.title }).waitFor()
		const reminder = page.locator('.fj-backup-reminder')
		await expect(reminder).toContainText('This project has never been backed up.')
		await expect(reminder).toHaveAttribute('role', 'status')
		await expectNoA11yViolations(page)

		const downloading = page.waitForEvent('download', { timeout: 120_000 })
		await page.getByRole('button', { name: 'Project menu' }).click()
		await page.locator('.fj-menu__item', { hasText: 'Export backup' }).click()
		const download = await downloading
		const today = new Date()
		const pad = (n: number) => String(n).padStart(2, '0')
		const stamp = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
		expect(download.suggestedFilename()).toBe(`${FIXTURE.title} ${stamp}.fjader`)
		await expect(page.locator('.fj-toasts')).toContainText('Backup saved')

		// 2: a stock SQLite reads it whole, with no write-ahead log.
		const checked = await checkWithBun(download)
		expect(checked.integrity).toBe('ok')
		expect(checked.userVersion).toBe(schemaVersion)
		expect(checked.walMode).toBe(false)
		expect(checked.extra).toEqual([])
		expect(checked.rows.node).toBeGreaterThan(600)
		expect(checked.rows.doc_state).toBeGreaterThan(600)

		// 8: the reminder is gone.
		await expect(reminder).toBeEmpty()

		// 8, 12, 13, 14: storage settings for the open project.
		await page.getByRole('button', { name: 'Project menu' }).click()
		await page.getByRole('button', { name: 'Storage settings' }).click()
		const dialog = page.getByRole('dialog', { name: 'Storage settings' })
		await expect(dialog).toBeVisible()
		const open = await settingsRow(dialog, `${FIXTURE.title} (open)`)
		await expect(open.lastBackup).toContainText('(today)')
		await expect(dialog).not.toContainText('942 MB')
		expect(open.bytes).not.toBe(987_654_321)
		await expectNoA11yViolations(page)
		await open.row.getByRole('button', { name: `Check database of ${FIXTURE.title}` }).click()
		await expect(open.row).toContainText('No problems found', { timeout: 60_000 })
		await expect(dialog.getByRole('status').filter({ hasText: 'No problems found' })).toHaveCount(1)
		await expectNoA11yViolations(page)
		await dialog.getByRole('button', { name: 'Close' }).click()

		// 12: within 5 percent of the file, once the project is closed.
		await page.getByRole('link', { name: 'Library', exact: true }).click()
		await expectLibrary(page)
		const real = await storedSize(page, FIXTURE.projectId)
		expect(Math.abs(open.bytes - real) / real).toBeLessThanOrEqual(0.05)

		// The same from the library, with no project open; the check opens the project itself.
		await page.goto('./#/')
		await expectLibrary(page)
		await page.getByRole('button', { name: 'Storage settings' }).click()
		const fromLibrary = page.getByRole('dialog', { name: 'Storage settings' })
		const closed = await settingsRow(fromLibrary, FIXTURE.title)
		expect(Math.abs(closed.bytes - real) / real).toBeLessThanOrEqual(0.05)
		await expect(closed.lastBackup).toContainText('(today)')
		await expect(fromLibrary).not.toContainText('942 MB')
		await closed.row.getByRole('button', { name: `Check database of ${FIXTURE.title}` }).click()
		await expect(closed.row).toContainText('No problems found', { timeout: 60_000 })
		await expectNoA11yViolations(page)
		await fromLibrary.getByRole('button', { name: 'Close' }).click()

		// 5: the file restores, and the restored project counts as backed up on the export date.
		await page.locator('input[type="file"]').setInputFiles({
			name: download.suggestedFilename(),
			mimeType: 'application/octet-stream',
			buffer: readFileSync(await download.path()),
		})
		await expect(page.locator('.fj-toasts')).toContainText('Restored “', { timeout: 120_000 })
		const restored = page.locator('.fj-projects__open').filter({ hasText: '(restored' })
		await expect(restored).toHaveCount(1)
		await restored.click()
		await expect(page.getByRole('heading', { level: 1, name: /\(restored / })).toBeVisible()
		await expect(page.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible()
		await expect(reminder).toBeEmpty()
		await page.getByRole('button', { name: 'Project menu' }).click()
		await page.getByRole('button', { name: 'Storage settings' }).click()
		const again = page.getByRole('dialog', { name: 'Storage settings' })
		const restoredRow = await settingsRow(again, /\(restored .*\(open\)$/)
		await expect(restoredRow.lastBackup).toContainText('(today)')
	})

	test('the storage error screen downloads the raw project file', async ({ page }) => {
		test.setTimeout(120_000)
		await harnessPage(page)
		const projectId = await page.evaluate(async () => {
			const h = window.harness
			const id = h.newProjectId()
			const s = await h.session(id, { create: 'Raw file', seed: 3 })
			await s.durable(s.type(40))
			// A schema version from the future: this build refuses to open the project.
			await s.sql('PRAGMA user_version = 99')
			await s.client.close()
			return id
		})
		await page.goto(`./#/p/${projectId}`)
		await expect(page.getByText('This project needs a newer version of Fjäder')).toBeVisible()
		const downloading = page.waitForEvent('download')
		await page.getByRole('button', { name: 'Download the project file' }).click()
		const download = await downloading
		expect(download.suggestedFilename()).toMatch(/^Raw file \d{4}-\d{2}-\d{2}\.fjader$/)
		await expectNoA11yViolations(page)
		// Byte for byte the database as stored (its write-ahead log is empty after the close).
		const sha = createHash('sha256')
			.update(readFileSync(await download.path()))
			.digest('hex')
		await harnessPage(page)
		const stored = await page.evaluate(async (id) => {
			const h = window.harness
			const files = await h.dbFiles(id)
			return {
				hash: await h.poolFileHash(id, '/project.db'),
				wal: files.find((f) => f.name === '/project.db-wal')?.size ?? 0,
			}
		}, projectId)
		expect(stored.wal).toBeLessThanOrEqual(4096)
		expect(sha).toBe(stored.hash)
		const checked = await checkWithBun(download)
		expect(checked.integrity).toBe('ok')
		expect(checked.userVersion).toBe(99)
		expect(checked.meta.title).toBe('Raw file')
		expect((checked.rows.doc_update ?? 0) + (checked.rows.doc_state ?? 0)).toBeGreaterThan(0)
	})
})
