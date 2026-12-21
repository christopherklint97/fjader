import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const root = path.join(import.meta.dir, '..')
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')

test('the Dockerfile builds with the Bun version of package.json', () => {
	const packageManager = (JSON.parse(read('package.json')) as { packageManager: string })
		.packageManager
	const dockerfile = read('Dockerfile').match(/^ARG BUN_VERSION=(\S+)$/m)?.[1]
	expect(`bun@${dockerfile}`).toBe(packageManager)
})
