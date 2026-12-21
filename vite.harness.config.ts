// The storage test harness (docs/specs/03-storage-worker.md, "Acceptance criteria"): a page that
// puts the storage client on `window` for the browser tests. Built in production mode into
// dist-harness/, which scripts/serve.ts serves under /harness/; never part of dist/.
import path from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
	root: 'tests/harness',
	base: './',
	define: {
		__FJADER_HARNESS__: 'true',
	},
	worker: { format: 'es' },
	optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
	build: {
		target: 'es2022',
		outDir: path.resolve('dist-harness'),
		emptyOutDir: true,
		rollupOptions: { input: path.resolve('tests/harness/storage.html') },
	},
})
