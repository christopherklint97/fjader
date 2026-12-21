// Bookmark handlers. Stubs until package 10 (docs/specs/10-navigation.md) replaces them.
import type { Ctx } from '../context'
import { notImplemented } from './stub'

export const bookmarkHandlers = {
	listBookmarks: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('listBookmarks'),
	putBookmark: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('putBookmark'),
	deleteBookmark: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('deleteBookmark'),
}
