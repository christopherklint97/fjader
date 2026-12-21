// Backup and diagnostics handlers. Stubs until package 13 (docs/specs/13-backup.md) replaces
// them; the change counter they use is Ctx.changes.
import type { Ctx } from '../context'
import { notImplemented } from './stub'

export const backupHandlers = {
	exportBackup: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('exportBackup'),
	markBackedUp: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('markBackedUp'),
	stats: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('stats'),
	check: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('check'),
}
