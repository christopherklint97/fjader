import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildFixture, FIXTURE } from './fixture'

test('the fixture has the shape of architecture.md section 13', async () => {
	const bytes = await buildFixture()
	const dir = mkdtempSync(path.join(tmpdir(), 'fjader-fixture-test-'))
	try {
		const file = path.join(dir, 'fixture.fjader')
		writeFileSync(file, bytes)
		const db = new Database(file, { readonly: true })
		const one = (sql: string) => (db.query(sql).values()[0] as unknown[])[0]
		expect(one('PRAGMA user_version')).toBe(1)
		expect(one("SELECT value FROM meta WHERE key = 'format'")).toBe('fjader-project')
		expect(one("SELECT count(*) FROM node WHERE kind = 'folder'")).toBe(FIXTURE.chapters)
		expect(one("SELECT count(*) FROM node WHERE kind = 'scene' AND trashed_at IS NULL")).toBe(601)
		expect(one('SELECT sum(words) FROM node WHERE trashed_at IS NULL')).toBe(FIXTURE.totalWords)
		expect(
			one("SELECT min(words) FROM node WHERE kind = 'scene' AND trashed_at IS NULL"),
		).toBeGreaterThanOrEqual(FIXTURE.minWords)
		expect(one(`SELECT words FROM node WHERE id = '${FIXTURE.bigSceneId}'`)).toBe(FIXTURE.bigScene)
		expect(one(`SELECT count(*) FROM doc_update WHERE scene_id = '${FIXTURE.loggedScene}'`)).toBe(
			FIXTURE.loggedUpdates,
		)
		expect(one('SELECT count(*) FROM doc_update')).toBe(FIXTURE.loggedUpdates)
		db.close()
		console.log(`fixture: ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB`)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}, 120_000)
