// Times a fixed main-thread workload in each perf browser, the way the budget tests run (Chromium
// at four times CPU slowdown, the phone viewport), so that a run's times can be compared with a
// reference machine's.
//   bun tests/perf/calibrate.ts <label>   writes tests/perf/results/calibration-<label>.<project>.json
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { type BrowserType, chromium, devices, webkit } from '@playwright/test'
import { median } from './stats'

const RESULTS_DIR = path.resolve('tests/perf/results')
const RUNS = 9

/** Plain JavaScript (objects, strings, sorting, a Map, JSON) and DOM work (building rows, style
 * and layout), in proportions like the app's open paths. Deterministic; returns its time in ms. */
export function workload(): number {
	const start = performance.now()
	const rows: { id: number; title: string; words: number }[] = []
	for (let i = 0; i < 20_000; i++)
		rows.push({ id: i, title: `Scene ${i}`, words: (i * 7919) % 3000 })
	rows.sort((a, b) => a.words - b.words || b.id - a.id)
	const byTitle = new Map<string, number>()
	for (const row of rows) byTitle.set(row.title.toUpperCase(), row.words)
	const json = JSON.stringify(rows.slice(0, 5000))
	let sum = (JSON.parse(json) as unknown[]).length + byTitle.size
	const root = document.createElement('div')
	for (let i = 0; i < 600; i++) {
		const el = document.createElement('div')
		el.className = 'row'
		el.style.padding = `${i % 5}px`
		el.textContent = `Row ${i} with some words in it`
		root.appendChild(el)
	}
	document.body.appendChild(root)
	sum += root.offsetHeight
	for (let i = 0; i < 600; i += 20) {
		;(root.children[i] as HTMLElement).style.width = `${100 + i}px`
		sum += (root.children[i] as HTMLElement).offsetWidth
	}
	root.remove()
	if (sum < 0) throw new Error('unreachable')
	return performance.now() - start
}

export const PROJECTS: { name: string; type: BrowserType; use: object; throttle: number }[] = [
	{ name: 'perf-chromium', type: chromium, use: devices['Desktop Chrome'], throttle: 4 },
	{ name: 'perf-webkit', type: webkit, use: devices['Desktop Safari'], throttle: 1 },
]

if (import.meta.main) {
	const label = process.argv[2] ?? 'run'
	const { phone } = await import('../viewports')
	mkdirSync(RESULTS_DIR, { recursive: true })
	for (const project of PROJECTS) {
		const browser = await project.type.launch()
		const { defaultBrowserType: _, ...use } = project.use as { defaultBrowserType?: string }
		const page = await browser.newPage({ ...use, ...phone })
		if (project.throttle !== 1) {
			const cdp = await page.context().newCDPSession(page)
			await cdp.send('Emulation.setCPUThrottlingRate', { rate: project.throttle })
		}
		await page.setContent('<!doctype html><body></body>')
		await page.evaluate(workload) // warm-up: the first run compiles
		const times: number[] = []
		for (let i = 0; i < RUNS; i++) times.push(await page.evaluate(workload))
		await browser.close()
		const value = median(times)
		const out = { label, project: project.name, value, times, at: new Date().toISOString() }
		writeFileSync(
			path.join(RESULTS_DIR, `calibration-${label}.${project.name}.json`),
			`${JSON.stringify(out, null, 2)}\n`,
		)
		console.log(
			`calibration ${label} [${project.name}]: ${value.toFixed(1)} ms (${times.map((t) => t.toFixed(1)).join(', ')})`,
		)
	}
}
