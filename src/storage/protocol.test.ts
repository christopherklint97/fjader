import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// The protocol is type-only. `bun run typecheck` compiles it under strict; this guards against
// `any` creeping in, which strict mode would accept.
test('storage/protocol.ts uses no any', () => {
	const source = readFileSync(new URL('./protocol.ts', import.meta.url), 'utf8')
	const code = source.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
	expect(code).not.toMatch(/\bany\b/)
})
