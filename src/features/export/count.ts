// The word count the first page prints. No imports, so that the export worker stays small.

/** The word count the first page prints: rounded to the nearest 100 (a half rounds up), and
 * never below 100 for a text that has words. */
export function roundedWords(words: number): number {
	if (words <= 0) return 0
	return Math.max(100, Math.round(words / 100) * 100)
}

export function wordCountLabel(words: number): string {
	return `about ${roundedWords(words).toLocaleString('en-US')} words`
}
