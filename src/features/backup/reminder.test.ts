// backupDue (docs/specs/13-backup.md, criterion 7) and, through the storage worker over Bun's
// SQLite, the changes the reminder must see (criterion 11).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { keyBetween } from '../../model/order'
import type { NodeRow, ProjectMeta } from '../../model/types'
import type { BackupExport } from '../../storage/protocol'
import { nodeEnv } from '../../storage/worker/testing/node-env'
import { createProject, node, startWorker, type TestWorker } from '../../storage/worker/testing/run'
import { reminderText } from './BackupReminder'
import { backupDue, daysAgo } from './reminder'

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date(2026, 5, 15, 12).getTime()

describe('backupDue (7)', () => {
	test('no changes since the backup: not due, however old', () => {
		expect(backupDue({ lastBackupAt: NOW - 30 * DAY, changedSinceBackup: false }, 5000, NOW)).toBe(
			false,
		)
	})
	test('changes, eight days after a backup: due; six days: not yet', () => {
		expect(backupDue({ lastBackupAt: NOW - 8 * DAY, changedSinceBackup: true }, 10, NOW)).toBe(true)
		expect(backupDue({ lastBackupAt: NOW - 6 * DAY, changedSinceBackup: true }, 10, NOW)).toBe(
			false,
		)
	})
	test('never backed up: due at 1,500 words, not at 500', () => {
		expect(backupDue({ lastBackupAt: null, changedSinceBackup: true }, 1500, NOW)).toBe(true)
		expect(backupDue({ lastBackupAt: null, changedSinceBackup: true }, 500, NOW)).toBe(false)
	})
})

describe('the reminder text', () => {
	test('days are calendar days', () => {
		expect(daysAgo(NOW - 9 * DAY, NOW)).toBe(9)
		expect(
			daysAgo(new Date(2026, 5, 14, 23, 59).getTime(), new Date(2026, 5, 15, 0, 1).getTime()),
		).toBe(1)
		expect(reminderText(NOW - 9 * DAY, NOW)).toBe('Last backup: 9 days ago')
		expect(reminderText(NOW - 1 * DAY, NOW)).toBe('Last backup: yesterday')
		expect(reminderText(NOW, NOW)).toBe('Last backup: today')
		expect(reminderText(null, NOW)).toBe('This project has never been backed up.')
	})
})

describe('changes after a backup (11)', () => {
	let root: string
	let t: TestWorker

	beforeEach(() => {
		root = mkdtempSync(path.join(tmpdir(), 'fjader-13-'))
		t = startWorker(nodeEnv(root))
	})

	afterEach(async () => {
		if (t.worker.session()) await t.call('close').catch(() => {})
		rmSync(root, { recursive: true, force: true })
	})

	/** A project with a second scene, just backed up eight days ago. */
	async function backedUp(): Promise<{ scene: NodeRow; other: NodeRow }> {
		const { scene } = await createProject(t)
		const other = node({ id: 'other', kind: 'scene', ord: keyBetween(scene.ord, null) })
		await t.call('createNodes', [other])
		const backup = await t.call<BackupExport>('exportBackup')
		await t.call('markBackedUp', { exportedAt: NOW - 8 * DAY, token: backup.token })
		const meta = await t.call<ProjectMeta>('getMeta')
		expect(meta.changedSinceBackup).toBe(false)
		expect(backupDue(meta, 5000, NOW)).toBe(false)
		return { scene, other }
	}

	async function seen(): Promise<boolean> {
		const meta = await t.call<ProjectMeta>('getMeta')
		return meta.changedSinceBackup && backupDue(meta, 5000, NOW)
	}

	test('moving a scene', async () => {
		const { scene, other } = await backedUp()
		await t.call('moveNode', other.id, null, keyBetween(null, scene.ord))
		expect(await seen()).toBe(true)
	})

	test('renaming a scene', async () => {
		const { scene } = await backedUp()
		await t.call('updateNode', scene.id, { title: 'Renamed' })
		expect(await seen()).toBe(true)
	})

	test('importNodes (createNodes, the path of "Add to project")', async () => {
		const { other } = await backedUp()
		await t.call('createNodes', [
			node({ id: 'imported', kind: 'scene', ord: keyBetween(other.ord, null) }),
		])
		expect(await seen()).toBe(true)
	})
})
