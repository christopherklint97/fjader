// The test harnesses: pages that put the storage client (docs/specs/03-storage-worker.md) or an
// editor pane over an open project (docs/specs/05-editor-windowing.md) on `window` for the
// browser tests. Built in production mode into dist-harness/, which scripts/serve.ts serves under
// /harness/; never part of dist/.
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
		rollupOptions: {
			input: {
				storage: path.resolve('tests/harness/storage.html'),
				editor: path.resolve('tests/harness/editor.html'),
			},
		},
	},
})
