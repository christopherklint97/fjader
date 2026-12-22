// "Export backup" end to end over the memory storage client and the project stores
// (docs/specs/13-backup.md, criteria 8 to 10): the order exportBackup, saveFile, markBackedUp.
import { describe, expect, test } from 'bun:test'
import { memoryProject, tick, typeAtEnd } from '../../project/test-helpers'
import { currentToasts } from '../../ui/toasts'
import { dropReadyBackup, finishBackup, readyBackup, startBackup } from './flow'
import { backupDue } from './reminder'
import { BACKUP_MIME, backupFileName } from './run-backup'
import { backupStatusOf, createBackupStatus } from './status'

const never = () => false

async function changedProject() {
	const setup = await memoryProject({ title: 'My: Novel' })
	await typeAtEnd(setup.project, setup.first, 'Some words.')
	await tick(5)
	const meta = await setup.client.getMeta()
	expect(meta.changedSinceBackup).toBe(true)
	return setup
}

describe('startBackup', () => {
	test('8: after a save that resolves, the backup is recorded and the reminder is gone', async () => {
		const { client, project } = await changedProject()
		client.now = () => new Date(2026, 0, 2, 10).getTime()
		const saved: { name: string; size: number; mime: string }[] = []
		const result = await startBackup(project, {
			needsTap: never,
			save: async (name, bytes, mime) => {
				saved.push({ name, size: bytes.byteLength, mime })
			},
		})
		expect(result).toBe('saved')
		expect(saved).toEqual([
			{ name: 'My Novel 2026-01-02.fjader', size: saved[0]?.size ?? -1, mime: BACKUP_MIME },
		])
		const meta = await client.getMeta()
		expect(meta.lastBackupAt).toBe(client.now())
		expect(meta.changedSinceBackup).toBe(false)
		const status = backupStatusOf(project).get()
		expect(status).toEqual({ lastBackupAt: client.now(), changedSinceBackup: false })
		expect(backupDue(status, 100_000, client.now())).toBe(false)
		expect(currentToasts().some((toast) => toast.message.includes('Backup saved'))).toBe(true)
	})

	test('9: a cancelled share sheet records nothing', async () => {
		const { client, project } = await changedProject()
		const before = await client.getMeta()
		const result = await startBackup(project, {
			needsTap: never,
			save: async () => {
				throw new DOMException('dismissed', 'AbortError')
			},
		})
		expect(result).toBe('cancelled')
		const after = await client.getMeta()
		expect(after.lastBackupAt).toBe(before.lastBackupAt)
		expect(after.changedSinceBackup).toBe(true)
		expect(client.calls.get('markBackedUp') ?? 0).toBe(0)
		expect(backupDue(after, 5000, Date.now())).toBe(true)
	})

	test('a save that fails records nothing and is reported', async () => {
		const { client, project } = await changedProject()
		const result = await startBackup(project, {
			needsTap: never,
			save: async () => {
				throw new Error('disk full')
			},
		})
		expect(result).toBe('failed')
		expect((await client.getMeta()).changedSinceBackup).toBe(true)
		expect(currentToasts().some((toast) => toast.message.includes('disk full'))).toBe(true)
	})

	test('10: text typed while the file is being saved keeps the project marked as changed', async () => {
		const { client, project, first } = await changedProject()
		const result = await startBackup(project, {
			needsTap: never,
			save: async () => {
				await typeAtEnd(project, first, ' More.')
				await tick(5)
			},
		})
		expect(result).toBe('saved')
		const meta = await client.getMeta()
		expect(meta.lastBackupAt).not.toBeNull()
		expect(meta.changedSinceBackup).toBe(true)
	})

	test('where the share sheet needs a fresh tap, the backup waits as ready', async () => {
		const { client, project } = await changedProject()
		const result = await startBackup(project, { needsTap: () => true })
		expect(result).toBe('ready')
		expect(client.calls.get('markBackedUp') ?? 0).toBe(0)
		const backup = await client.exportBackup()
		const shared = await finishBackup(
			project,
			{ ...backup, name: backupFileName('x', backup.exportedAt) },
			{ save: async () => {} },
		)
		expect(shared).toBe('saved')
		expect((await client.getMeta()).changedSinceBackup).toBe(false)
	})

	test('a waiting backup is dropped when its project closes, not when another does', async () => {
		const { project } = await changedProject()
		const other = await memoryProject()
		expect(await startBackup(project, { needsTap: () => true })).toBe('ready')
		const waiting = () => readyBackup()
		expect(waiting()).not.toBeNull()
		dropReadyBackup(other.project)
		expect(waiting()).not.toBeNull()
		dropReadyBackup(project)
		expect(waiting()).toBeNull()
	})

	test('a saved file whose date cannot be recorded is reported as saved', async () => {
		const { client, project } = await changedProject()
		client.failNext('markBackedUp')
		const result = await startBackup(project, { needsTap: never, save: async () => {} })
		expect(result).toBe('unrecorded')
		expect(currentToasts().some((toast) => toast.message.includes('could not be recorded'))).toBe(
			true,
		)
		expect((await client.getMeta()).changedSinceBackup).toBe(true)
	})

	test('a second start while one runs does nothing', async () => {
		const { project } = await changedProject()
		let release = () => {}
		const first = startBackup(project, {
			needsTap: never,
			save: () =>
				new Promise<void>((resolve) => {
					release = resolve
				}),
		})
		await tick(5)
		expect(await startBackup(project, { needsTap: never })).toBe('busy')
		release()
		expect(await first).toBe('saved')
	})
})

describe('11: tree changes through the project store after a backup', () => {
	const saveNothing = async () => {}
	const cases: [string, (setup: Awaited<ReturnType<typeof memoryProject>>) => Promise<void>][] = [
		['moving a scene', ({ project, first }) => project.store.move(first, null, null)],
		['renaming a scene', ({ project, first }) => project.store.update(first, { title: 'New' })],
		[
			'importNodes ("Add to project")',
			({ project }) => {
				const now = Date.now()
				return project.store.importNodes([
					{
						id: crypto.randomUUID(),
						parentId: null,
						ord: 'z0',
						kind: 'scene',
						title: 'Imported',
						synopsis: '',
						status: 'none',
						labels: [],
						words: 0,
						chars: 0,
						blocks: 0,
						createdAt: now,
						updatedAt: now,
						trashedAt: null,
					},
				])
			},
		],
	]
	for (const [name, change] of cases) {
		test(`${name} brings the reminder back`, async () => {
			const setup = await changedProject()
			const { project } = setup
			const status = createBackupStatus(project, 5)
			const off = status.subscribe(() => {})
			expect(await startBackup(project, { needsTap: never, save: saveNothing })).toBe('saved')
			await status.refresh()
			expect(status.get().changedSinceBackup).toBe(false)
			await change(setup)
			await tick(30)
			expect(status.get().changedSinceBackup).toBe(true)
			// A week and a day after the backup, with changes: due.
			const later = (status.get().lastBackupAt ?? 0) + 8 * 24 * 60 * 60 * 1000
			expect(backupDue(status.get(), 100, later)).toBe(true)
			off()
		})
	}
})

describe('backup status', () => {
	test('follows changed_since_backup in storage after a change', async () => {
		const { client, project, first } = await memoryProject()
		const status = createBackupStatus(project, 5)
		const seen: boolean[] = []
		const off = status.subscribe(() => seen.push(status.get().changedSinceBackup))
		await tick(5)
		expect(status.get().changedSinceBackup).toBe(false)
		await typeAtEnd(project, first, 'Words.')
		await tick(30)
		expect((await client.getMeta()).changedSinceBackup).toBe(true)
		expect(status.get().changedSinceBackup).toBe(true)
		expect(seen).toEqual([true])
		off()
	})
})
