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
	},
	build: {
		target: 'es2022',
		outDir: 'dist',
		emptyOutDir: true,
	},
})
