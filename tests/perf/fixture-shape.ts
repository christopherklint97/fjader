// The shape of the test project (architecture.md section 13), apart from fixture.ts so that
// Playwright tests, which run in Node, can read it without Bun's SQLite.
export const FIXTURE = {
	projectId: 'fixture',
	title: 'The Test Project',
	chapters: 150,
	scenesPerChapter: 4,
	minWords: 100,
	maxWords: 3000,
	bigScene: 10_000,
	totalWords: 300_000,
	/** The scene with a log of this many updates, never compacted. */
	loggedScene: 'logged-scene',
	loggedUpdates: 200,
	/** The 10,000-word scene. */
	bigSceneId: 'big-scene',
} as const
