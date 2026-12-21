// Prints the budget results in tests/perf/results/ as a Markdown table for the job summary.
//   bun tests/perf/summary.ts >> "$GITHUB_STEP_SUMMARY"
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { PerfResult } from './measure'

const dir = path.join(import.meta.dir, 'results')
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : []
const results = files
	.map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as PerfResult)
	.sort((a, b) => a.name.localeCompare(b.name) || a.project.localeCompare(b.project))

console.log('### Performance budgets\n')
if (results.length === 0) {
	console.log('No results were recorded.')
} else {
	console.log('| Measure | Project | Value | Budget | Result |')
	console.log('|---|---|---:|---:|---|')
	for (const r of results) {
		const verdict = r.pass ? 'pass' : `**over budget** (attempt ${r.attempt})`
		console.log(`| ${r.name} | ${r.project} | ${r.value} | ${r.budget} | ${verdict} |`)
	}
}
