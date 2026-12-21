// Criterion 8 of docs/specs/03-storage-worker.md: while a page types one change every 100 ms, the
// browser process is killed; on reopening, the database passes integrity_check, every update
// reported durable is there, and the sequence has no gap. Twenty kills per engine. The typing
// lost in the worst kill is held to the typingLost budget.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { type BrowserContext, expect, test } from '@playwright/test'
import { budgets } from '../perf/budgets'
import { report } from '../perf/measure'

const KILLS = 20
const CHANGE_MS = 100
const SEED = 5

/** SIGKILLs every process started for this profile directory, with its process group. */
function killProfile(dir: string): number {
	let killed = 0
	for (const entry of readdirSync('/proc')) {
		if (!/^\d+$/.test(entry)) continue
		let cmdline: string
		let stat: string
		try {
			cmdline = readFileSync(`/proc/${entry}/cmdline`, 'utf8')
			stat = readFileSync(`/proc/${entry}/stat`, 'utf8')
		} catch {
			continue
		}
		if (!cmdline.includes(dir)) continue
		// The process group is the fifth field, after the parenthesised command name.
		const group = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2])
		for (const target of [-group, Number(entry)]) {
			try {
				process.kill(target, 'SIGKILL')
				killed++
			} catch {
				// Already gone.
			}
		}
	}
	return killed
}

test('8: a killed browser loses no durable change and leaves an intact database', async ({
	playwright,
	browserName,
}, info) => {
	test.skip(process.platform !== 'linux', 'reads /proc to kill the browser')
	test.setTimeout(KILLS * 20_000 + 60_000)
	const browserType = playwright[browserName]
	const baseURL = info.project.use.baseURL as string
	const profile = mkdtempSync(path.join(tmpdir(), 'fjader-kill-'))
	const durable: number[] = []
	const typed: number[] = []
	const lostMs: number[] = []

	async function launch(): Promise<BrowserContext> {
		const context = await browserType.launchPersistentContext(profile, { baseURL })
		await context.exposeBinding('reportDurable', (_source, i: number, seq: number) => {
			durable[i] = Math.max(durable[i] ?? 0, seq)
		})
		await context.exposeBinding('reportTyped', (_source, i: number, seq: number) => {
			typed[i] = Math.max(typed[i] ?? 0, seq)
		})
		const page = context.pages()[0] ?? (await context.newPage())
		await page.goto('./harness/storage.html')
		await page.waitForFunction(() => window.harness?.ready === true)
		return context
	}

	/** Opens the project of kill i after the kill and checks it. */
	async function check(context: BrowserContext, i: number) {
		const page = context.pages()[0]
		if (!page) throw new Error('no page')
		const result = await page.evaluate(
			async ({ i, seed }) => {
				const h = window.harness
				const s = await h.session(`kill-${i}`)
				const integrity = (await s.sql('PRAGMA integrity_check'))[0]?.[0]
				const [doc] = await s.client.openDocs([s.sceneId])
				if (!doc) throw new Error('no document')
				const text = h.storedText(doc)
				const expected = h.expectedText(s.sceneId, seed, doc.lastSeq)
				await s.client.close()
				return { integrity, lastSeq: doc.lastSeq, gapless: text === expected }
			},
			{ i, seed: SEED },
		)
		expect(result.integrity, `kill ${i}`).toBe('ok')
		expect(result.lastSeq, `kill ${i}: durable changes kept`).toBeGreaterThanOrEqual(
			durable[i] ?? 0,
		)
		expect(result.gapless, `kill ${i}: no gap in the sequence`).toBe(true)
		lostMs.push(Math.max(0, (typed[i] ?? 0) - result.lastSeq) * CHANGE_MS)
	}

	try {
		for (let i = 0; i <= KILLS; i++) {
			const context = await launch()
			if (i > 0) await check(context, i - 1)
			if (i === KILLS) {
				await context.close()
				break
			}
			const page = context.pages()[0]
			if (!page) throw new Error('no page')
			await page.evaluate(
				async ({ i, seed, every }) => {
					const h = window.harness
					const s = await h.session(`kill-${i}`, { create: `Kill ${i}`, seed })
					const w = window as unknown as {
						reportDurable(i: number, seq: number): void
						reportTyped(i: number, seq: number): void
					}
					s.client.on((e) => {
						if (e.type === 'durable') w.reportDurable(i, e.seq)
					})
					setInterval(() => w.reportTyped(i, s.type()), every)
				},
				{ i, seed: SEED, every: CHANGE_MS },
			)
			await page.waitForTimeout(1000 + Math.floor(Math.random() * 2000))
			expect(killProfile(profile)).toBeGreaterThan(0)
			await context.close().catch(() => {})
		}
		expect(durable.length).toBe(KILLS)
		expect(Math.min(...durable)).toBeGreaterThan(0)
		report('storage-kill-lost-ms', Math.max(...lostMs), budgets.typingLost.phone)
	} finally {
		killProfile(profile)
		rmSync(profile, { recursive: true, force: true })
	}
})
