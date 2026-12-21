// The import rule (architecture.md section 3). A directory of src/ may import only from
// directories earlier in LAYERS (and from itself); a feature never imports another feature;
// sw/ imports only from platform/. Files directly in src/ (the entry) may import anything.
// Worker and asset URLs (`new URL('./x', import.meta.url)`) count as imports, and an import()
// whose specifier is not a string literal is refused, because it cannot be checked.
//
//   bun scripts/check-imports.ts [srcDir]     exits 1 and lists every violation
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

export const LAYERS = [
	'model',
	'platform',
	'i18n',
	'ui',
	'storage',
	'project',
	'editor',
	'features',
	'app',
] as const

export interface Violation {
	file: string
	specifier: string
	reason: string
}

/** Every module specifier in a file: static imports and re-exports (type-only ones too),
 * dynamic `import()` with a string literal, and `new URL('…', import.meta.url)`. */
export function importSpecifiers(source: string): string[] {
	const found: string[] = []
	const patterns = [
		/^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])([^'"]+)\1/gm,
		/^\s*import\s*(['"])([^'"]+)\1/gm,
		/\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g,
		/\bnew\s+URL\s*\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)/g,
	]
	for (const pattern of patterns) {
		for (const match of source.matchAll(pattern)) {
			if (match[2]) found.push(match[2])
		}
	}
	return found
}

function isKnown(dir: string): boolean {
	return dir === 'sw' || (LAYERS as readonly string[]).includes(dir)
}

/** How many `import(…)` calls in a file have a specifier that is not a string literal.
 * Comments are ignored. */
export function computedImports(source: string): number {
	const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
	return [...code.matchAll(/\bimport\s*\(\s*(?!(['"])[^'"]*\1\s*\))/g)].length
}

/** Where a path relative to src/ sits: its top directory and, under features/, the feature. */
function placeOf(relative: string): { dir: string; feature?: string } {
	const parts = relative.split('/')
	// A one-part path is a file in src/ itself, or a directory imported through its index.
	if (parts.length === 1) return { dir: isKnown(relative) ? relative : '' }
	const dir = parts[0] as string
	return dir === 'features' ? { dir, feature: parts[1] } : { dir }
}

/** Why importing `to` from `from` (both relative to src/, with '/') breaks the rule, or null. */
export function ruleViolation(from: string, to: string): string | null {
	if (to.startsWith('../') || to === '..') return 'imports from outside src/'
	const a = placeOf(from)
	const b = placeOf(to)
	if (a.dir === '') return null
	if (!isKnown(a.dir)) return `src/${a.dir}/ is not a directory in the import rule`
	if (b.dir === '') return 'imports the entry file'
	if (!isKnown(b.dir)) return `src/${b.dir}/ is not a directory in the import rule`

	if (a.dir === 'sw') {
		return b.dir === 'sw' || b.dir === 'platform' ? null : 'sw/ imports only from platform/'
	}
	if (b.dir === 'sw') return null
	if (a.dir === 'features' && b.dir === 'features') {
		return a.feature === b.feature ? null : 'a feature imports another feature'
	}
	const ia = LAYERS.indexOf(a.dir as (typeof LAYERS)[number])
	const ib = LAYERS.indexOf(b.dir as (typeof LAYERS)[number])
	return ib <= ia ? null : `${a.dir}/ imports from ${b.dir}/, which comes later`
}

function sourceFiles(dir: string): string[] {
	const files: string[] = []
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name)
		if (entry.isDirectory()) files.push(...sourceFiles(full))
		else if (/\.(?:ts|tsx|mts|js|jsx)$/.test(entry.name)) files.push(full)
	}
	return files
}

export function checkImports(srcDir: string): Violation[] {
	const root = path.resolve(srcDir)
	const violations: Violation[] = []
	for (const file of sourceFiles(root)) {
		const from = path.relative(root, file).split(path.sep).join('/')
		const source = readFileSync(file, 'utf8')
		if (computedImports(source) > 0) {
			violations.push({
				file: `src/${from}`,
				specifier: 'import(…)',
				reason: 'import() with a specifier that is not a string literal cannot be checked',
			})
		}
		for (const specifier of importSpecifiers(source)) {
			if (!specifier.startsWith('.')) continue // packages
			const target = path.resolve(path.dirname(file), specifier.replace(/[?#].*$/, ''))
			const to = path.relative(root, target).split(path.sep).join('/')
			const reason = ruleViolation(from, to)
			if (reason) violations.push({ file: `src/${from}`, specifier, reason })
		}
	}
	return violations
}

if (import.meta.main) {
	const violations = checkImports(process.argv[2] ?? 'src')
	for (const v of violations) console.error(`${v.file}: "${v.specifier}": ${v.reason}`)
	if (violations.length > 0) {
		console.error(`\n${violations.length} import rule violation(s); see architecture.md section 3`)
		process.exit(1)
	}
	console.log('import rule: no violations')
}
