// The test project of architecture.md section 13, from a fixed seed: 150 chapters holding 600
// scenes of 100 to 3,000 words, plus one scene of 10,000 words, 300,000 words in all. It is
// written as a backup file through the storage worker's own code over Bun's SQLite. One more
// scene, outside the word total's chapters, keeps 200 logged updates for the load budget.
//
//   bun tests/perf/fixture.ts <out.fjader>
import { Database } from 'bun:sqlite'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Node as PMNode } from 'prosemirror-model'
import { stateFromDoc } from '../../src/model/convert'
import { keysBetween } from '../../src/model/order'
import { prose } from '../../src/model/prose'
import { random } from '../../src/model/test-docs'
import type { NodeRow } from '../../src/model/types'
import type { NewNode } from '../../src/storage/protocol'
import { nodeEnv } from '../../src/storage/worker/testing/node-env'
import { node, startWorker } from '../../src/storage/worker/testing/run'
import { Typist } from '../../src/storage/worker/testing/typist'
import { FIXTURE } from './fixture-shape'

export { FIXTURE }

const VOCABULARY = (
	'the and a of to in was he she it that his her with as for on at by had from they ' +
	'river stone light morning letter window garden voice winter road house night door ' +
	'quiet slowly turned looked remembered across under before after against through ' +
	'Anna Erik Malmö harbour bridge kitchen station coffee train rain snow summer'
).split(' ')

/** Scene word counts: 600 between min and max that sum to the total less the big scene. */
function sceneWords(rnd: () => number): number[] {
	const count = FIXTURE.chapters * FIXTURE.scenesPerChapter
	const target = FIXTURE.totalWords - FIXTURE.bigScene
	const weights = Array.from({ length: count }, () => rnd() ** 2)
	const sum = weights.reduce((a, b) => a + b, 0)
	const spare = target - count * FIXTURE.minWords
	const words = weights.map((w) =>
		Math.min(FIXTURE.maxWords, FIXTURE.minWords + Math.floor((w / sum) * spare)),
	)
	// Rounding leaves a few words over; they go to the first scenes.
	let left = target - words.reduce((a, b) => a + b, 0)
	for (let i = 0; left > 0; i = (i + 1) % count) {
		if ((words[i] as number) < FIXTURE.maxWords) {
			words[i] = (words[i] as number) + 1
			left--
		}
	}
	return words
}

/** A scene document of exactly `words` words in paragraphs of 20 to 120 words. */
function sceneDoc(rnd: () => number, words: number): PMNode {
	const { schema } = prose
	const paragraphs: PMNode[] = []
	let left = words
	while (left > 0) {
		const length = Math.min(left, 20 + Math.floor(rnd() * 100))
		const parts: string[] = []
		for (let i = 0; i < length; i++) {
			parts.push(VOCABULARY[Math.floor(rnd() * VOCABULARY.length)] as string)
		}
		paragraphs.push(schema.node('paragraph', null, [schema.text(`${parts.join(' ')}.`)]))
		left -= length
	}
	return schema.node('doc', null, paragraphs)
}

export async function buildFixture(): Promise<Uint8Array> {
	const root = mkdtempSync(path.join(tmpdir(), 'fjader-fixture-'))
	try {
		const env = nodeEnv(root)
		env.clock.now = Date.UTC(2026, 0, 15, 12)
		const t = startWorker(env, { batchMs: 5, retryMs: 5 })
		await t.open({ projectId: FIXTURE.projectId, create: { title: FIXTURE.title, lang: 'en' } })
		// The project starts with one empty scene; the fixture replaces it.
		const [first] = await t.call<NodeRow[]>('loadTree')
		if (first) await t.call('purgeNodes', [first.id])

		const rnd = random(2026)
		const words = sceneWords(rnd)
		const chapterKeys = keysBetween(null, null, FIXTURE.chapters + 1)
		const nodes: NewNode[] = []
		const now = env.now()
		for (let c = 0; c < FIXTURE.chapters; c++) {
			const chapterId = `chapter-${c + 1}`
			nodes.push(
				node({
					id: chapterId,
					kind: 'folder',
					ord: chapterKeys[c] as string,
					title: `Chapter ${c + 1}`,
					createdAt: now,
					updatedAt: now,
				}),
			)
			const count = FIXTURE.scenesPerChapter + (c === 0 ? 1 : 0)
			const sceneKeys = keysBetween(null, null, count)
			for (let s = 0; s < count; s++) {
				const big = c === 0 && s === count - 1
				const id = big ? FIXTURE.bigSceneId : `scene-${c + 1}-${s + 1}`
				const n = big ? FIXTURE.bigScene : (words[c * FIXTURE.scenesPerChapter + s] as number)
				nodes.push({
					...node({
						id,
						kind: 'scene',
						parentId: chapterId,
						ord: sceneKeys[s] as string,
						title: `Scene ${c + 1}.${s + 1}`,
						createdAt: now,
						updatedAt: now,
					}),
					state: stateFromDoc(sceneDoc(rnd, n)),
				})
			}
		}
		// Trashed, so that it is outside the manuscript's word total.
		nodes.push(
			node({
				id: FIXTURE.loggedScene,
				kind: 'scene',
				ord: chapterKeys[FIXTURE.chapters] as string,
				title: 'Logged',
				createdAt: now,
				updatedAt: now,
				trashedAt: now,
			}),
		)
		for (let i = 0; i < nodes.length; i += 50) {
			await t.call('createNodes', nodes.slice(i, i + 50))
		}
		await t.call('close')

		// The logged scene's updates go in after close, which would have compacted them.
		const file = env.dbFile(FIXTURE.projectId)
		const db = new Database(file)
		const typist = new Typist(FIXTURE.loggedScene, null, 11)
		const insert = db.prepare(
			'INSERT INTO doc_update (scene_id, seq, at, bytes) VALUES (?, ?, ?, ?)',
		)
		db.transaction(() => {
			for (let i = 0; i < FIXTURE.loggedUpdates; i++) {
				const u = typist.next()
				insert.run(FIXTURE.loggedScene, u.seq, now, u.bytes)
			}
		})()
		db.run('PRAGMA wal_checkpoint(TRUNCATE)')
		db.close()
		return new Uint8Array(readFileSync(file))
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
}

if (import.meta.main) {
	const out = process.argv[2]
	if (!out) throw new Error('usage: bun tests/perf/fixture.ts <out.fjader>')
	const bytes = await buildFixture()
	mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
	writeFileSync(out, bytes)
	console.log(`fixture: ${out}, ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB`)
}
