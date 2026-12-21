import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { resolveBuildId } from './scripts/build-id'

const buildId = resolveBuildId()

/** Writes the build id into <meta name="fjader-build"> (architecture.md section 11). */
function buildIdMeta(): Plugin {
	return {
		name: 'fjader-build-id',
		transformIndexHtml(html) {
			if (!html.includes('__FJADER_BUILD_ID__')) {
				throw new Error('index.html has no __FJADER_BUILD_ID__ placeholder')
			}
			return html.replaceAll('__FJADER_BUILD_ID__', buildId)
		},
	}
}

export default defineConfig({
	// Relative URLs, so that the build runs from any path.
	base: './',
	plugins: [react(), buildIdMeta()],
	define: {
		__BUILD_ID__: JSON.stringify(buildId),
		// The storage worker's test hooks exist only in the harness build (vite.harness.config.ts).
		__FJADER_HARNESS__: 'false',
	},
	// The storage worker is a module worker; the SQLite package must not be pre-bundled, or its
	// WASM file is not found (architecture.md section 6.2).
	worker: { format: 'es' },
	optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
	build: {
		target: 'es2022',
		outDir: 'dist',
		emptyOutDir: true,
	},
})
