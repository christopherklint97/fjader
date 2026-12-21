// Search handlers. Stubs until package 09 (docs/specs/09-find-search.md) replaces them.
import type { Ctx } from '../context'
import { notImplemented } from './stub'

export const searchHandlers = {
	search: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('search'),
	searchScene: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('searchScene'),
	allText: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('allText'),
}
