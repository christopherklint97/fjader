// The performance budgets of docs/PLAN.md section 6, the single table every budget test reads.
// Times are in milliseconds unless the name says otherwise. In CI both engines are held to the
// phone values (architecture.md section 13); `desktop` is for runs on a desktop machine.
// Where the plan gives one figure ("same"), both values are that figure.

export interface Budget {
	phone: number
	desktop: number
}

const same = (value: number): Budget => ({ phone: value, desktop: value })

export const budgets = {
	openProject: {
		/** Open a project to an editable cursor at the last position, app installed, cold. */
		cold: { phone: 1500, desktop: 800 },
		/** The same, warm. The plan gives no desktop figure; the phone one applies. */
		warm: same(500),
		/** Of which: starting the storage worker to the tree loaded. */
		workerToTree: same(300),
		/** Of which: navigation to openProject resolved, the tree in memory, at four times CPU
		 * slowdown in Chromium (docs/specs/04-project-state.md). */
		toStores: same(500),
	},
	keystroke: {
		/** Key event to the first frame after the edit is applied, 95th percentile. */
		p95: { phone: 32, desktop: 16 },
		/** 99th percentile. The plan gives no desktop figure; the phone one applies.
		 * Known exception (PLAN section 6, architecture.md section 13): in the 10,000-word scene,
		 * keystrokes are measured without CPU slowdown in Chromium. */
		p99: same(100),
	},
	/** Jump to any scene, from choosing it to text painted and editable. */
	jumpToScene: { phone: 200, desktop: 100 },
	tree: {
		/** Open the tree on the fixture (about 750 nodes), from the click to the rows painted, in
		 * Chromium at four times CPU slowdown (docs/specs/06-tree-structure.md). */
		open: same(100),
		/** From choosing a row to the Navigator.goTo call. */
		goTo: same(16),
		/** From a move to the tree showing it. */
		move: same(100),
	},
	crossScene: {
		/** Select All twice followed by Copy on the fixture, at four times CPU slowdown in Chromium
		 * (docs/specs/07-cross-scene-editing.md). Was 200, from Spike A, which held every scene in
		 * memory as plain text; here most scenes are read from storage and converted, so it is
		 * held to the same figure as delete50. */
		copyAll: same(500),
		/** Deleting a selection that spans 50 scenes. */
		delete50: same(500),
	},
	/** Load one scene's document from storage, including one with 200 logged changes. */
	loadScene: same(50),
	/** Project-wide search for a word or phrase, first results shown. */
	search: { phone: 150, desktop: 80 },
	/** Project-wide regular-expression search. */
	regexSearch: { phone: 1500, desktop: 500 },
	/** Page count updated after an edit (screenplay, 120 pages), off the main thread. */
	pageCount: { phone: 100, desktop: 50 },
	/** Scroll position shift when scenes mount or unmount, in CSS px. */
	scrollShiftPx: same(1),
	/** Longest blank area during a fast scroll. */
	blankDuringScroll: same(100),
	/** Write batch in the storage worker, 95th percentile. */
	writeBatchP95: same(20),
	/** A change made to the change durable, 95th percentile (docs/specs/03-storage-worker.md). */
	changeDurableP95: same(500),
	/** Main-thread time per change sent to storage, 95th percentile (docs/specs/03-storage-worker.md). */
	changeMainThreadP95: same(2),
	/** Snapshot one scene. */
	snapshotScene: same(50),
	restoreScene: {
		/** Restore one scene of up to 3,000 words from a snapshot. */
		upTo3000Words: same(100),
		/** Restore the 10,000-word scene. */
		words10000: same(250),
	},
	/** Compare two versions of the 10,000-word scene, at four times CPU slowdown
	 * (docs/specs/11-snapshots.md). */
	compareScene: same(200),
	/** Count the words of a selection spanning the whole fixture, at four times CPU slowdown in
	 * Chromium (docs/specs/12-word-targets.md; not in the plan). */
	selectionWords: same(100),
	/** JavaScript heap with the project open, in MB (an automated guard). */
	heapMb: same(50),
	/** Stored size of the test project before snapshots, in MB. */
	storedSizeMb: same(30),
	/** Export the test project as DOCX, from "Export" to the bytes handed to saveFile, in Chromium
	 * at four times CPU slowdown (docs/specs/14-docx-export.md; not in the plan). */
	exportFixture: same(10_000),
	/** Longest main-thread task during that export. */
	exportLongestTask: same(100),
	backup: {
		/** Export the test project as a backup, from choosing "Export backup" to the bytes handed to
		 * saveFile, in both engines (docs/specs/13-backup.md; not in the plan). */
		export: same(2000),
		/** Restore that backup, from choosing the file to the project listed. */
		restore: same(3000),
		/** The backup file's size, in MB. */
		sizeMb: same(12),
		/** Longest main-thread task during the export or the restore. */
		longestTask: same(100),
	},
	/** Import a 300,000-word DOCX, from choosing the file to the preview shown, in Chromium at four
	 * times CPU slowdown (docs/specs/15-import.md; not in the plan). */
	importPreview: same(20_000),
	/** From "Create project" to the project open (the editor's caret is package 05's). */
	importCreate: same(5000),
	/** Recomputing the preview after removing a boundary. */
	importRecompute: same(200),
	/** Typing lost if the app is killed. */
	typingLost: same(1000),
} as const satisfies Record<string, Budget | Record<string, Budget>>

/** Budgets within reach of the runner's speed. GitHub's arm64 runners come in machines about two
 * times apart (the same build measures open-project-to-stores at about 270 or 460 ms, tree-open at
 * about 36 or 95 ms, export-longest-task at about 42 or 105 ms), so in CI these are checked against
 * the pull request's base build, timed in turns on the same runner (tests/perf/compare.ts), rather
 * than against the budget alone: the measure name, and the file that measures it. Chromium only.
 * backup-export-longest-task is about two times apart as well (about 20 or 45 ms), but far enough
 * under its budget on either machine to stay checked against it alone. */
export const compared = {
	'open-project-to-stores': 'open-project.perf.ts',
	'tree-open': 'tree.perf.ts',
	'export-longest-task': 'export.perf.ts',
} as const

/** A compared measure fails when its median is this much over the base build's. Identical builds
 * on one runner differ by up to 4% (median against median of five turns each); a slowdown of 30%
 * shows as about 1.3. */
export const COMPARE_TOLERANCE = 1.15

/** A compared measure fails above this multiple of its budget, whatever the base build measures. */
export const COMPARE_CEILING = 1.5
