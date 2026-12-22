// The wordsToday handler and the daily_words behaviour it relies on (docs/specs/12-word-targets.md,
// criterion 4), over Bun's SQLite.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { localDay } from './env'
import type { WordsToday } from './handlers/words'
import { LockTable, type NodeEnv, nodeEnv } from './testing/node-env'
import { createProject, FAST, startWorker, type TestWorker } from './testing/run'
import { Typist } from './testing/typist'

let root: string
let env: NodeEnv
let workers: TestWorker[]

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'fjader-12-'))
	env = nodeEnv(root, new LockTable())
	workers = []
})

afterEach(async () => {
	for (const t of workers) if (t.worker.session()) await t.call('close').catch(() => {})
	rmSync(root, { recursive: true, force: true })
})

function start(): TestWorker {
	const t = startWorker(env, FAST)
	workers.push(t)
	return t
}

const yesterday = new Date(2026, 5, 1, 21, 0).getTime()
const today = new Date(2026, 5, 2, 9, 0).getTime()

const dailyRows = (t: TestWorker) =>
	t.db().all('SELECT day, start_words, end_words FROM daily_words ORDER BY day')

/** A project whose scene holds `words` words, typed and compacted yesterday. */
async function writtenYesterday(t: TestWorker, words: string) {
	env.clock.now = yesterday
	const { scene, doc } = await createProject(t)
	const typist = new Typist(scene.id, doc)
	const u = typist.type(words)
	t.append(scene.id, u.seq, u.bytes)
	await t.call('flush')
	return { scene, typist }
}

describe('wordsToday', () => {
	test('a day without changes is answered with the stored total, and nothing is written', async () => {
		const t = start()
		await writtenYesterday(t, 'one two three four')
		env.clock.now = today
		expect(await t.call<WordsToday>('wordsToday')).toEqual({
			day: localDay(today),
			startWords: 4,
			endWords: 4,
		})
		expect(await dailyRows(t)).toEqual([[localDay(yesterday), 0, 4]])
	})

	test("4: the first compaction today starts today's row at yesterday's end_words", async () => {
		const t = start()
		const { scene, typist } = await writtenYesterday(t, 'one two three four')
		env.clock.now = today
		const u = typist.type(' five six')
		t.append(scene.id, u.seq, u.bytes)
		await t.call('flush')
		expect(await dailyRows(t)).toEqual([
			[localDay(yesterday), 0, 4],
			[localDay(today), 4, 6],
		])
		expect(await t.call<WordsToday>('wordsToday')).toEqual({
			day: localDay(today),
			startWords: 4,
			endWords: 6,
		})
	})
})
