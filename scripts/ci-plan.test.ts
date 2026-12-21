import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const script = path.join(import.meta.dir, 'ci-plan.sh')
let repo: string

function git(...args: string[]): string {
	const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
	if (result.status !== 0) throw new Error(result.stderr)
	return result.stdout.trim()
}

/** Commits the given files on top of `parent` and returns the new commit. */
function commit(parent: string, files: string[]): string {
	git('checkout', '-q', '--detach', parent)
	for (const file of files) {
		mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
		writeFileSync(path.join(repo, file), `${Math.random()}\n`)
	}
	git('add', '-A')
	git('commit', '-q', '-m', 'change')
	return git('rev-parse', 'HEAD')
}

function plan(env: Record<string, string>): string {
	const result = spawnSync('bash', [script], {
		cwd: repo,
		encoding: 'utf8',
		env: { PATH: process.env.PATH ?? '', ...env },
	})
	expect(result.status).toBe(0)
	return result.stdout.match(/^code=(\w+) /m)?.[1] ?? 'missing'
}

let base: string

beforeAll(() => {
	repo = mkdtempSync(path.join(tmpdir(), 'fjader-plan-'))
	git('init', '-q')
	git('config', 'user.email', 'ci@example.invalid')
	git('config', 'user.name', 'CI')
	git('config', 'commit.gpgsign', 'false')
	writeFileSync(path.join(repo, 'README.md'), 'x\n')
	git('add', '-A')
	git('commit', '-q', '-m', 'base')
	base = git('rev-parse', 'HEAD')
})

afterAll(() => rmSync(repo, { recursive: true, force: true }))

const push = (files: string[]) => plan({ EVENT: 'push', BEFORE: base, SHA: commit(base, files) })

describe('ci-plan.sh', () => {
	test('documentation only gives code=false', () => {
		expect(push(['docs/specs/x.md'])).toBe('false')
		expect(push(['README.md', 'LICENSE', 'spikes/a/src/x.ts', 'docs/img.png'])).toBe('false')
	})

	test('any other path gives code=true', () => {
		expect(push(['docs/x.md', 'src/main.tsx'])).toBe('true')
		expect(push(['src/notes.md'])).toBe('true')
		expect(push(['package.json'])).toBe('true')
		expect(push(['.github/workflows/ci.yml'])).toBe('true')
	})

	test('moving code into docs/ is not documentation only', () => {
		const withCode = commit(base, ['src/x.ts'])
		mkdirSync(path.join(repo, 'docs'), { recursive: true })
		git('mv', 'src/x.ts', 'docs/x.ts')
		git('commit', '-q', '-m', 'move')
		expect(plan({ EVENT: 'push', BEFORE: withCode, SHA: git('rev-parse', 'HEAD') })).toBe('true')
	})

	test('in doubt it gives code=true', () => {
		const head = commit(base, ['docs/y.md'])
		expect(
			plan({ EVENT: 'push', BEFORE: '0000000000000000000000000000000000000000', SHA: head }),
		).toBe('true')
		expect(plan({ EVENT: 'push', BEFORE: 'deadbeef', SHA: head })).toBe('true')
		expect(plan({ EVENT: 'workflow_dispatch' })).toBe('true')
	})

	test('a pull request diffs its merge commit against the base', () => {
		const docs = commit(base, ['docs/z.md'])
		git('checkout', '-q', '--detach', base)
		git('merge', '-q', '--no-ff', '-m', 'merge', docs)
		expect(plan({ EVENT: 'pull_request' })).toBe('false')
	})
})
