import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { playwrightVersionErrors } from './check-playwright-version'

const pkg = (version: string) =>
	JSON.stringify({ devDependencies: { '@playwright/test': version } })
const lock = (version: string) =>
	`{\n  "packages": {\n    "@playwright/test": ["@playwright/test@${version}", "", {}, "sha512-x"],\n  }\n}`
const workflow = (version: string) =>
	`jobs:\n  browser:\n    container:\n      image: mcr.microsoft.com/playwright:v${version}-noble\n`

describe('playwrightVersionErrors', () => {
	test('passes when all three agree', () => {
		expect(playwrightVersionErrors(pkg('1.66.1'), lock('1.66.1'), workflow('1.66.1'))).toEqual([])
	})

	test('fails when package.json changes without the container tag', () => {
		const errors = playwrightVersionErrors(pkg('1.67.0'), lock('1.67.0'), workflow('1.66.1'))
		expect(errors).toHaveLength(1)
		expect(errors[0]).toContain('v1.66.1-noble')
	})

	test('fails when package.json and bun.lock disagree', () => {
		expect(playwrightVersionErrors(pkg('1.67.0'), lock('1.66.1'), workflow('1.66.1'))).toHaveLength(
			1,
		)
	})

	test('fails on a version range', () => {
		expect(
			playwrightVersionErrors(pkg('^1.66.1'), lock('1.66.1'), workflow('1.66.1')).length,
		).toBeGreaterThan(0)
	})

	test('fails when the workflow has no Playwright image', () => {
		expect(playwrightVersionErrors(pkg('1.66.1'), lock('1.66.1'), 'jobs: {}')).toHaveLength(1)
	})

	test('the repository agrees with itself', () => {
		const root = path.join(import.meta.dir, '..')
		const read = (file: string) => readFileSync(path.join(root, file), 'utf8')
		expect(
			playwrightVersionErrors(
				read('package.json'),
				read('bun.lock'),
				read('.github/workflows/ci.yml'),
			),
		).toEqual([])
	})
})
