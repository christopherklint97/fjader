// Checks the compared budgets (budgets.ts) against the pull request's base build on the same
// runner: each measure is timed in turns, base then this build, ROUNDS times, and the medians are
// compared. Fails when this build is more than COMPARE_TOLERANCE over the base, or over
// COMPARE_CEILING times the budget whatever the base does. A measure the base build does not have
// yet is held to its budget.
//   bun tests/perf/compare.ts <base checkout, built> [rounds]
// Both checkouts need `bun run build` and `bun run build:harness` done. Prints a Markdown table,
// which CI appends to the job summary.
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { budgets, COMPARE_CEILING, COMPARE_TOLERANCE, compared } from './budgets'
import type { PerfResult } from './measure'
import { median } from './stats'

const PROJECT = 'perf-chromium'
const BUDGET: Record<keyof typeof compared, number> = {
	'open-project-to-stores': budgets.openProject.toStores.phone,
	'tree-open': budgets.tree.open.phone,
}

const baseDir = process.argv[2]
const rounds = Number(process.argv[3] ?? 5)
if (!baseDir || !existsSync(baseDir)) {
	console.error('usage: bun tests/perf/compare.ts <base checkout> [rounds]')
	process.exit(2)
}
const sides = { base: path.resolve(baseDir), head: process.cwd() } as const
type Side = keyof typeof sides

/** Runs one perf file in one checkout; returns the measure's value, or null when it was not
 * recorded. The test's own verdict is ignored: the base build's tests still fail over budget. */
function measure(side: Side, name: keyof typeof compared): number | null {
	const dir = sides[side]
	const file = path.join(dir, 'tests/perf/results', `${name}.${PROJECT}.json`)
	rmSync(file, { force: true })
	if (!existsSync(path.join(dir, 'tests/perf', compared[name]))) return null
	const run = Bun.spawnSync(
		[
			'bunx',
			'playwright',
			'test',
			`--project=${PROJECT}`,
			'--retries=0',
			'--workers=1',
			`tests/perf/${compared[name]}`,
		],
		{
			cwd: dir,
			env: { ...process.env, ...(side === 'head' ? headEnv : {}) },
			stdout: 'pipe',
			stderr: 'pipe',
		},
	)
	if (!existsSync(file)) {
		console.error(
			`${side}: ${name} was not recorded\n${run.stdout.toString()}${run.stderr.toString()}`,
		)
		return null
	}
	return (JSON.parse(readFileSync(file, 'utf8')) as PerfResult).value
}

/** Extra environment for this build's runs only (FJADER_COMPARE_HEAD_ENV='A=1 B=2'): the lab's
 * artificial slowdown. */
const headEnv = Object.fromEntries(
	(process.env.FJADER_COMPARE_HEAD_ENV ?? '')
		.split(/\s+/)
		.filter(Boolean)
		.map((pair) => pair.split('=') as [string, string]),
)

const names = Object.keys(compared) as (keyof typeof compared)[]
const times: Record<Side, Record<string, number[]>> = { base: {}, head: {} }
for (let round = 1; round <= rounds; round++) {
	for (const name of names) {
		for (const side of ['base', 'head'] as const) {
			const value = measure(side, name)
			if (value === null) continue
			const list = times[side][name] ?? []
			list.push(value)
			times[side][name] = list
			console.log(`round ${round} ${side} ${name}: ${value}`)
		}
	}
}

let failed = false
const rows: string[] = []
for (const name of names) {
	const budget = BUDGET[name]
	const head = times.head[name] ?? []
	const base = times.base[name] ?? []
	if (head.length === 0) {
		failed = true
		rows.push(`| ${name} | – | – | – | ${budget} | **not recorded** |`)
		continue
	}
	const h = median(head)
	const b = base.length > 0 ? median(base) : null
	const ratio = b === null ? null : h / b
	let verdict = 'pass'
	if (h > budget * COMPARE_CEILING) verdict = `**over the ceiling** (${budget * COMPARE_CEILING})`
	else if (ratio === null && h > budget) verdict = '**over budget** (no base measure)'
	else if (ratio !== null && ratio > COMPARE_TOLERANCE)
		verdict = `**${Math.round((ratio - 1) * 100)}% slower than base** (tolerance ${Math.round((COMPARE_TOLERANCE - 1) * 100)}%)`
	if (verdict !== 'pass') failed = true
	rows.push(
		`| ${name} | ${b === null ? '–' : b.toFixed(1)} | ${h.toFixed(1)} | ${ratio === null ? '–' : ratio.toFixed(3)} | ${budget} | ${verdict} |`,
	)
}

const table = [
	`### Compared with the base build (${PROJECT}, median of ${rounds} turns each, same runner)\n`,
	'| Measure | Base | This build | Ratio | Budget | Result |',
	'|---|---:|---:|---:|---:|---|',
	...rows,
	'',
].join('\n')
console.log(table)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`)
process.exit(failed ? 1 : 0)
