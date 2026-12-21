// The browser job runs in the container mcr.microsoft.com/playwright:v<version>-noble, whose
// browsers belong to one Playwright version. This fails when package.json, bun.lock and the
// container tags in the workflow do not all name the same version.
//
//   bun scripts/check-playwright-version.ts
import { readFileSync } from 'node:fs'
import path from 'node:path'

const PACKAGE = '@playwright/test'
const IMAGE = /mcr\.microsoft\.com\/playwright:v([^\s'"]+?)-noble\b/g

export function playwrightVersionErrors(
	packageJson: string,
	bunLock: string,
	workflow: string,
): string[] {
	const errors: string[] = []
	const pkg = JSON.parse(packageJson) as {
		dependencies?: Record<string, string>
		devDependencies?: Record<string, string>
	}
	const declared = pkg.devDependencies?.[PACKAGE] ?? pkg.dependencies?.[PACKAGE]
	if (!declared) return [`package.json does not list ${PACKAGE}`]
	if (!/^\d+\.\d+\.\d+$/.test(declared)) {
		errors.push(`package.json must pin ${PACKAGE} exactly (found "${declared}")`)
	}

	const locked = bunLock.match(/"@playwright\/test":\s*\[\s*"@playwright\/test@([^"]+)"/)?.[1]
	if (!locked) errors.push(`bun.lock has no resolved version of ${PACKAGE}`)
	else if (locked !== declared) {
		errors.push(`bun.lock has ${PACKAGE} ${locked}, package.json ${declared}`)
	}

	const tags = [...workflow.matchAll(IMAGE)].map((m) => m[1])
	if (tags.length === 0) errors.push('the workflow names no mcr.microsoft.com/playwright image')
	for (const tag of tags) {
		if (tag !== locked) {
			errors.push(`the workflow runs playwright:v${tag}-noble, bun.lock has ${PACKAGE} ${locked}`)
		}
	}
	return errors
}

if (import.meta.main) {
	const root = path.join(import.meta.dir, '..')
	const read = (file: string) => readFileSync(path.join(root, file), 'utf8')
	const errors = playwrightVersionErrors(
		read('package.json'),
		read('bun.lock'),
		read('.github/workflows/ci.yml'),
	)
	for (const error of errors) console.error(error)
	if (errors.length > 0) process.exit(1)
	console.log('Playwright: package.json, bun.lock and the CI container agree')
}
