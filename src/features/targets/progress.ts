// What the indicator shows and announces (docs/specs/12-word-targets.md): its texts, the progress
// of a bar, when reaching a target is announced, and how a typed target is read.
import { t } from '../../i18n'

const numbers = new Intl.NumberFormat()

export const formatCount = (n: number): string => numbers.format(n)

export function wordsText(count: number): string {
	return count === 1
		? t('targets.words.one')
		: t('targets.words.other', { count: formatCount(count) })
}

export function selectedText(count: number): string {
	return count === 1
		? t('targets.selected.one')
		: t('targets.selected.other', { count: formatCount(count) })
}

/** The share of a target reached, from 0 to 1. */
export function fraction(count: number, target: number): number {
	if (target <= 0) return 0
	return Math.min(1, Math.max(0, count / target))
}

export interface ProgressState {
	total: number
	targetWords: number | null
	/** Today's words, or null while unknown. */
	today: number | null
	targetDaily: number | null
	day: string | null
}

/** Decides when reaching a target is announced: when the count crosses the target while the
 * project is open, once per target value for the manuscript and once per day for the daily
 * target. A target that is already reached when it is set, or when the project opens, is not
 * announced. */
export function createAnnouncer(): { next(state: ProgressState): string | null } {
	let prev: ProgressState | null = null
	const manuscriptDone = new Set<number>()
	let dailyDoneOn: string | null = null

	return {
		next(state) {
			const before = prev
			prev = state
			if (!before) return null
			const messages: string[] = []
			const target = state.targetWords
			if (
				target !== null &&
				state.total >= target &&
				before.total < target &&
				!manuscriptDone.has(target)
			) {
				manuscriptDone.add(target)
				messages.push(t('targets.reached.manuscript', { target: formatCount(target) }))
			}
			const daily = state.targetDaily
			if (
				daily !== null &&
				state.today !== null &&
				before.today !== null &&
				state.day !== null &&
				state.day === before.day &&
				state.today >= daily &&
				before.today < daily &&
				dailyDoneOn !== state.day
			) {
				dailyDoneOn = state.day
				messages.push(t('targets.reached.daily', { target: formatCount(daily) }))
			}
			return messages.length > 0 ? messages.join(' ') : null
		},
	}
}

/** A target as typed: empty is no target (null); otherwise a whole number above zero, with digit
 * group separators allowed. Anything else is undefined (invalid). */
export function parseTarget(input: string): number | null | undefined {
	const text = input.trim()
	if (text === '') return null
	// "90000", or groups of three after a separator: "90,000", "90.000", "90 000", "1'000'000".
	if (!/^(\d+|\d{1,3}([\s,.'’\u00a0\u202f]\d{3})+)$/.test(text)) return undefined
	const n = Number(text.replace(/\D/g, ''))
	return n > 0 && n <= 1_000_000_000 ? n : undefined
}
