// The daily counter's read side. A stub until package 12 (docs/specs/12-word-targets.md)
// replaces it; compaction already writes daily_words (compact.ts).
import type { Ctx } from '../context'
import { notImplemented } from './stub'

export const wordHandlers = {
	wordsToday: (_ctx: Ctx, ..._args: unknown[]) => notImplemented('wordsToday'),
}
