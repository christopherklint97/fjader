import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { checkImports, computedImports, importSpecifiers, ruleViolation } from './check-imports'

let dirs: string[] = []

function fixture(files: Record<string, string>): string {
	const root = mkdtempSync(path.join(tmpdir(), 'fjader-imports-'))
	dirs.push(root)
	for (const [name, content] of Object.entries(files)) {
		const file = path.join(root, 'src', name)
		mkdirSync(path.dirname(file), { recursive: true })
		writeFileSync(file, content)
	}
	return path.join(root, 'src')
}

afterEach(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
	dirs = []
})

function runScript(src: string) {
	return spawnSync('bun', [path.join(import.meta.dir, 'check-imports.ts'), src], {
		encoding: 'utf8',
	})
}

describe('check-imports.ts', () => {
	test('fails when a file in model/ imports from app/', () => {
		const src = fixture({
			'model/schema.ts': "import { App } from '../app/App'\nexport const x = App\n",
			'app/App.tsx': 'export const App = 1\n',
		})
		expect(checkImports(src)).toEqual([
			{
				file: 'src/model/schema.ts',
				specifier: '../app/App',
				reason: 'model/ imports from app/, which comes later',
			},
		])
		const run = runScript(src)
		expect(run.status).toBe(1)
		expect(run.stderr).toContain('src/model/schema.ts')
	})

	test('fails when one feature imports another', () => {
		const src = fixture({
			'features/search/Search.tsx': "import type { X } from '../snapshots/Snapshots'\n",
			'features/snapshots/Snapshots.tsx': 'export type X = 1\n',
		})
		expect(checkImports(src).map((v) => v.reason)).toEqual(['a feature imports another feature'])
		expect(runScript(src).status).toBe(1)
	})

	test('fails on a worker URL that breaks the rule, and on a computed import()', () => {
		const src = fixture({
			'model/a.ts': "const w = new Worker(new URL('../storage/worker/main.ts', import.meta.url))\n",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: source text of a fixture
			'project/b.ts': 'const name = "x"\nconst m = () => import(`../features/${name}/index`)\n',
			'storage/worker/main.ts': 'export {}\n',
		})
		expect(
			checkImports(src)
				.map((v) => `${v.file}: ${v.reason}`)
				.sort(),
		).toEqual([
			'src/model/a.ts: model/ imports from storage/, which comes later',
			'src/project/b.ts: import() with a specifier that is not a string literal cannot be checked',
		])
	})

	test('passes for imports that follow the rule', () => {
		const src = fixture({
			'main.tsx': "import { App } from './app/App'\n",
			'app/App.tsx': [
				"import { t } from '../i18n'",
				"import { a } from '../features/search/a'",
				"import { start } from '../sw/page'",
				"import React from 'react'",
				"const lazy = () => import('../editor/Pane')",
			].join('\n'),
			'features/search/a.ts': "import { b } from './b'\nimport { s } from '../../project/store'\n",
			'sw/page.ts': "import { reloadApp } from '../platform/lifecycle'\n",
			'model/ids.ts': "export * from './other'\n",
		})
		expect(checkImports(src)).toEqual([])
		expect(runScript(src).status).toBe(0)
	})

	test('the repository itself follows the rule', () => {
		expect(checkImports(path.join(import.meta.dir, '..', 'src'))).toEqual([])
	})
})

describe('ruleViolation', () => {
	test('each directory may import only earlier ones', () => {
		expect(ruleViolation('platform/env.ts', 'model/ids.ts')).toBeNull()
		expect(ruleViolation('model/ids.ts', 'platform/env.ts')).not.toBeNull()
		expect(ruleViolation('ui/Dialog.tsx', 'i18n/index.ts')).toBeNull()
		expect(ruleViolation('storage/client.ts', 'project/store.ts')).not.toBeNull()
		expect(ruleViolation('app/App.tsx', 'features/x/X.tsx')).toBeNull()
	})

	test('sw/ imports only platform/', () => {
		expect(ruleViolation('sw/sw.ts', 'platform/build.ts')).toBeNull()
		expect(ruleViolation('sw/sw.ts', 'model/ids.ts')).not.toBeNull()
		expect(ruleViolation('app/App.tsx', 'sw/page.ts')).toBeNull()
	})

	test('unknown directories and paths outside src/ are violations', () => {
		expect(ruleViolation('misc/x.ts', 'model/ids.ts')).not.toBeNull()
		expect(ruleViolation('model/x.ts', '../scripts/serve.ts')).not.toBeNull()
		expect(ruleViolation('model/x.ts', 'main.tsx')).not.toBeNull()
	})
})

test('importSpecifiers reads multi-line, type-only, re-export and dynamic imports', () => {
	const source = [
		'import {',
		'  a,',
		'  b,',
		"} from './one'",
		"import type { T } from './two'",
		"export { c } from './three'",
		"import './four.css'",
		"const x = await import('./five')",
		"// import { z } from './commented'",
		"const s = 'not an import from ./six'",
	].join('\n')
	expect(importSpecifiers(source).sort()).toEqual(
		['./five', './four.css', './one', './three', './two'].sort(),
	)
	expect(importSpecifiers("new URL('./w.ts', import.meta.url)")).toEqual(['./w.ts'])
})

test('computedImports ignores literal imports and comments', () => {
	expect(computedImports('import(\'./a\'); import("./b")')).toBe(0)
	expect(computedImports('// a dynamic import() here\n/* import(x) */ const u = "https://x"')).toBe(
		0,
	)
	expect(computedImports('import(name)')).toBe(1)
	// biome-ignore lint/suspicious/noTemplateCurlyInString: source text being scanned
	expect(computedImports('import(`./${name}`)')).toBe(1)
	expect(computedImports("import('./a' + b)")).toBe(1)
})
