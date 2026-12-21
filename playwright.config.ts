import { defineConfig, devices } from '@playwright/test'
import { phone } from './tests/viewports'

const PORT = Number(process.env.PORT ?? 4173)
const CI = Boolean(process.env.CI)

// Functional tests (tests/e2e) run in Chromium and WebKit at the phone viewport by default; a
// test switches to the desktop one with test.use(desktop). Budget tests (tests/perf) run WebKit
// at device pixel ratio 1, because Linux WebKit paints in software and its frame times at ratio
// 2 measure the host, not the app (architecture.md section 13).
export default defineConfig({
	forbidOnly: CI,
	reporter: CI ? [['list'], ['github']] : 'list',
	use: {
		baseURL: `http://localhost:${PORT}`,
		trace: 'retain-on-failure',
	},
	webServer: {
		command: 'bun scripts/serve.ts dist',
		env: { PORT: String(PORT) },
		url: `http://localhost:${PORT}/healthz`,
		reuseExistingServer: !CI,
	},
	projects: [
		{
			name: 'chromium',
			testDir: 'tests/e2e',
			testMatch: '**/*.e2e.ts',
			retries: CI ? 1 : 0,
			use: { ...devices['Desktop Chrome'], ...phone },
		},
		{
			name: 'webkit',
			testDir: 'tests/e2e',
			testMatch: '**/*.e2e.ts',
			retries: CI ? 1 : 0,
			use: { ...devices['Desktop Safari'], ...phone },
		},
		{
			name: 'perf-chromium',
			testDir: 'tests/perf',
			testMatch: '**/*.perf.ts',
			// A failed measurement is run once more before the job fails.
			retries: 1,
			fullyParallel: false,
			use: { ...devices['Desktop Chrome'], ...phone },
		},
		{
			name: 'perf-webkit',
			testDir: 'tests/perf',
			testMatch: '**/*.perf.ts',
			retries: 1,
			fullyParallel: false,
			use: { ...devices['Desktop Safari'], ...phone, deviceScaleFactor: 1 },
		},
	],
})
