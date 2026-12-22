// Today's words (docs/specs/12-word-targets.md, criterion 5 and the today.ts contract).
import { describe, expect, test } from 'bun:test'
import { memoryProject, setText, tick, typeAtEnd } from '../../project/test-helpers'
import { localDay } from '../../storage/worker/env'
import { createTodayTracker, RETRY_MS, todayWords } from './today'

const day1 = new Date(2026, 5, 1, 23, 50).getTime()
const day2 = new Date(2026, 5, 2, 0, 10).getTime()

/** Resolves once the memory client has answered and the tracker has taken the answer. */
const settle = () => tick(0).then(() => tick(0))

describe('todayWords', () => {
	test('is the live total minus the day’s start, negative after deleting more than was written', () => {
		expect(todayWords(1040, { startWords: 400 })).toBe(640)
		expect(todayWords(380, { startWords: 400 })).toBe(-20)
	})
})

describe('createTodayTracker', () => {
	test('asks storage once for the day, and again only after a failure has cooled down', async () => {
		let calls = 0
		let fail = true
		let clock = day1
		const tracker = createTodayTracker({
			storage: {
				wordsToday: async () => {
					calls++
					if (fail) throw new Error('io')
					return { day: localDay(day1), startWords: 7, endWords: 9 }
				},
			},
			now: () => clock,
		})
		await settle()
		expect(tracker.row()).toBeNull()
		tracker.check()
		expect(calls).toBe(1)
		fail = false
		clock += RETRY_MS
		tracker.check()
		await settle()
		expect(tracker.row()).toEqual({ day: localDay(day1), startWords: 7 })
		tracker.check()
		tracker.check()
		expect(calls).toBe(2)
		tracker.destroy()
	})

	test('5: when the local date changes while open, today restarts from zero at the next change', async () => {
		let clock = day1
		const { client, project, first } = await memoryProject()
		client.now = () => clock
		await setText(project, first, 'one two three')
		await client.flush()
		const tracker = createTodayTracker({ storage: client, now: () => clock })
		let notified = 0
		tracker.subscribe(() => notified++)
		await settle()
		const total = () => project.store.totalWords()
		expect(tracker.row()).toEqual({ day: localDay(day1), startWords: 0 })
		expect(todayWords(total(), tracker.row() as { startWords: number })).toBe(3)

		// Past midnight: nothing has changed yet, so the tracker is not asked.
		clock = day2
		expect(tracker.row()?.day).toBe(localDay(day1))

		// The next change: the indicator checks the date on it, and storage starts the new day
		// at the stored total, which does not hold the change yet.
		await typeAtEnd(project, first, ' four')
		await tick(300)
		tracker.check()
		await settle()
		expect(tracker.row()).toEqual({ day: localDay(day2), startWords: 3 })
		expect(notified).toBe(2)
		expect(todayWords(total(), tracker.row() as { startWords: number })).toBe(1)

		// The day's first compaction writes the same start.
		await client.flush()
		await expect(client.wordsToday()).resolves.toEqual({
			day: localDay(day2),
			startWords: 3,
			endWords: 4,
		})
		tracker.destroy()
		await project.close()
	})

	test('the date moving back: the earlier day is kept, and storage is asked once', async () => {
		let clock = day2
		let asked = 0
		const tracker = createTodayTracker({
			storage: {
				wordsToday: async () => {
					asked++
					return { day: localDay(clock), startWords: asked, endWords: asked }
				},
			},
			now: () => clock,
		})
		await settle()
		expect(tracker.row()).toEqual({ day: localDay(day2), startWords: 1 })
		clock = day1
		for (let i = 0; i < 20; i++) {
			tracker.check()
			await settle()
		}
		expect(tracker.row()).toEqual({ day: localDay(day1), startWords: 2 })
		expect(asked).toBe(2)
		tracker.destroy()
	})

	test('an answer for another day than the current one (a midnight race) is not kept', async () => {
		let clock = day2
		const tracker = createTodayTracker({
			storage: { wordsToday: async () => ({ day: localDay(day1), startWords: 1, endWords: 1 }) },
			now: () => clock,
		})
		await settle()
		expect(tracker.row()).toBeNull()
		clock = day1
		tracker.check()
		await settle()
		expect(tracker.row()?.day).toBe(localDay(day1))
		tracker.destroy()
	})
})
