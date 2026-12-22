// The daily counter's read side (docs/specs/12-word-targets.md). Compaction writes daily_words
// (compact.ts); this only reads it.
import { manuscriptWords } from '../compact'
import type { Ctx } from '../context'
import { localDay } from '../env'

export interface WordsToday {
	day: string
	startWords: number
	endWords: number
}

export const wordHandlers = {
	/** Today's daily_words row, by the device's local date. A day with no row yet (no change made
	 * today) is answered with the stored manuscript total as both its start and its end, and
	 * nothing is written. */
	async wordsToday(ctx: Ctx): Promise<WordsToday> {
		const day = localDay(ctx.env.now())
		const row = (
			await ctx.db.all('SELECT start_words, end_words FROM daily_words WHERE day = ?', [day])
		)[0]
		if (row) return { day, startWords: Number(row[0]), endWords: Number(row[1]) }
		const total = await manuscriptWords(ctx.db)
		return { day, startWords: total, endWords: total }
	},
}
