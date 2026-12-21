# Phase 1 specs

Phase 1 is the prose-writing MVP defined in `docs/PLAN.md` section 10: project tree, prose editor, composite view, navigation and search, find and replace (added by the owner's decision 4), snapshots, word targets, focus mode, offline PWA, backup file, DOCX manuscript export, and DOCX, Markdown and text import.

Read in this order:

1. `docs/PLAN.md`, especially section 6 (performance budgets) and section 13 (spike outcomes).
2. `architecture.md` in this directory: the decisions and contracts every package shares.
3. The spec of the package being built.

A **work package** is something one engineer can build in one reviewable pull request. Each spec has the same sections: goal; user-visible behaviour; contracts provided and consumed; data model changes; acceptance criteria; performance budgets; accessibility and mobile; out of scope; dependencies. A spec's contracts and `architecture.md` are precise enough that two packages with no dependency between them can be built at the same time without coordination. If a spec is unclear or wrong, fix the spec in its own pull request first.

## Packages in build order

| # | Spec | What it delivers | Depends on |
|---|---|---|---|
| 00 | `00-scaffold-ci.md` | Repository layout, tool chain, empty app shell, test harnesses, the CI workflow | none |
| 01 | `01-model-contracts.md` | Prose schema, plain text and positions, order keys, provenance rules, Yjs conversion, all shared types | 00 |
| 02 | `02-pwa-updates.md` | Installable app, offline start, the update flow that never mixes builds | 00 |
| 03 | `03-storage-worker.md` | SQLite on OPFS in a worker: write path, compaction, lock, migrations, tree and document storage | 01 |
| 04 | `04-project-state.md` | The four stores (tree, scene documents, undo, navigation), the library screen with restore from backup, the project screen's regions | 01; 03 for browser tests |
| 05 | `05-editor-windowing.md` | The composite view: per-scene editors, mounting window, scroll anchoring, typing, formatting commands, undo keys | 01, 04; 03 for budget tests |
| 06 | `06-tree-structure.md` | Tree sidebar and sheet: create, rename, drag to reorder, split, merge, Trash, details | 04 |
| 07 | `07-cross-scene-editing.md` | Caret movement, selection, copy, cut, paste and delete across scene boundaries | 05 |
| 08 | `08-editor-chrome.md` | Formatting toolbar, on-screen keyboard handling, focus mode | 05 |
| 09 | `09-find-search.md` | In-app find and project-wide search, text and regular expression | 03, 05 |
| 10 | `10-navigation.md` | Quick open, bookmarks, back and forward | 03, 04 |
| 11 | `11-snapshots.md` | Manual and automatic snapshots, compare, restore | 03, 04 |
| 12 | `12-word-targets.md` | Manuscript and daily word targets, selected word count | 03, 04; 05 for the selection count |
| 13 | `13-backup.md` | Export of a whole project as one file, the proof that it restores, reminders, storage settings | 03, 04 |
| 14 | `14-docx-export.md` | DOCX in standard manuscript format | 01, 03, 04 |
| 15 | `15-import.md` | Import of DOCX, Markdown and text with a correctable split into chapters and scenes | 01, 03, 04 |
| 16 | `16-split-view.md` | Two panes side by side on wide screens | 05, 07 |
| 17 | `17-deploy.md` | A container image of each `main` build, served with the right headers, and the script that runs it on the owner's server | 00, 02 |
| 18 | `18-find-replace.md` | Replace and replace all, from the find bar | 07, 09 |

## Dependency graph

```mermaid
graph TD
  P00[00 scaffold and CI] --> P01[01 model and contracts]
  P00 --> P02[02 offline shell and updates]
  P01 --> P03[03 storage worker]
  P01 --> P04[04 project state and library]
  P03 -.browser tests.-> P04
  P04 --> P05[05 editor: windowed scenes]
  P03 -.budget tests.-> P05
  P04 --> P06[06 tree and structure]
  P05 --> P07[07 cross-scene editing]
  P05 --> P08[08 toolbar, keyboard, focus mode]
  P03 --> P09[09 find and search]
  P05 --> P09
  P03 --> P10[10 quick open, bookmarks, history]
  P04 --> P10
  P03 --> P11[11 snapshots]
  P04 --> P11
  P03 --> P12[12 word targets]
  P04 --> P12
  P03 --> P13[13 backup and restore]
  P04 --> P13
  P03 --> P14[14 DOCX export]
  P04 --> P14
  P03 --> P15[15 import]
  P04 --> P15
  P05 --> P16[16 split view]
  P07 --> P16
  P02 --> P17[17 deploy]
  P07 --> P18[18 find and replace]
  P09 --> P18
```

## What can be built at the same time

Packages in the same row touch different files and can be written at the same time. Where one needs another in the same row to finish its tests, the note says so.

| Stage | Packages | Starts when |
|---|---|---|
| A | 00 | now |
| B | 01, 02 | 00 is merged |
| C | 03, 04 | 01 is merged. 04's unit work uses the in-memory storage client it defines; its browser tests need 03. |
| D | 05, 06, 10, 11, 12, 13, 14, 15 | 03 and 04 are merged. 13, 14 and 15 do not need the editor. 06, 10, 11 and 12 can be written alongside 05, but their end-to-end tests that look at the text need 05, so they merge after it. |
| E | 07, 08, 09 | 05 is merged |
| F | 16, 18 | 07 is merged; 18 also needs 09 |
| any time after B | 17 | 02 is merged |

The longest chain is 00, 01, 04, 05, 07, 16. The first build a writer can use for real work is the end of stage D with 05, 06 and 13 merged: write, structure, and get the text out again. Packages 14 and 15 make it a manuscript tool; stage E makes it comfortable. A **release to writers** means the first build that anyone other than the owner stores real work in; the real-device checks below gate it, not the merging of packages.

Why packages in one stage do not collide:

- Storage features each own one handler file that exists as a stub from package 03 (`architecture.md` section 6.3), and schema version 1 already contains every Phase 1 table, so no package adds a migration.
- Interface features each own one component file that exists as a stub from package 04, mounted in a named region of the project screen.
- Shortcuts are ids in one table from package 00.
- Features never import each other; they meet through the stores and the editor contract (`architecture.md` section 3).

## Done means

A package is done when all of these hold:

1. Every acceptance criterion in its spec is covered by an automated test that passes in CI, or, where the spec says "manual", by a result recorded in the pull request.
2. Every budget in its spec has a measurement in `tests/perf/` that passes, and the pull request states the measured figures.
3. The screens it adds pass the accessibility checks named in its spec.
4. It changes no contract in `architecture.md` or another package's spec. If it must, the contract change is a separate pull request that is merged first.
5. Runtime dependencies it adds are in the table in `architecture.md` section 3 and in `THIRD_PARTY_NOTICES.md` where code or fonts are bundled.
6. If what was built contradicts `docs/PLAN.md`, the plan is corrected in the same pull request.

## Decisions

The owner decided all six on 2026-12-21. The analysis behind each is kept short; the specs carry the consequences.

### 1. Hosting: self-hosted for now, public later

**Decided:** self-hosted for now: a container image (built in CI, published to the GitHub container registry) run on the owner's own server and reachable only on the owner's private network over HTTPS; public hosting later.

- The app is static files and needs no cross-origin isolation headers (Spike B), so any static host works. A container gives full control of the cache headers and a real 404, using the same server code the tests use (`scripts/serve.ts`); its cost is an image build on `main` and a server to keep running. Package 17 specifies it.
- **The address is permanent, and the private address is not the permanent one.** Everything a writer stores is kept by the browser under the app's origin, and changing the address strands it there. When public hosting arrives it should be on a domain the project controls (not `<user>.github.io/fjader/`, whose origin is shared with the account's other sites, nor a host's own subdomain), and anyone who stored work at the private address must move it by backup and restore (package 13). Until then, only the owner should store real work in the app.
- **The update strategy does not depend on the host.** The service worker verifies and serves one complete build on any host (`architecture.md` section 11); headers are a second layer.

### 2. Building before the phone checks

**Decided:** keep building. The Spike A and Spike B phone checklists stay open owner checks, recorded in the table below. They no longer block merging packages 03 and 05; they block a release to writers. The specs isolate each provisional choice in one module (`architecture.md` section 17), so a failed check changes one module after the fact.

### 3. Selection across scenes on touch devices

**Decided:** selection within one scene on touch in Phase 1, with "Select scene" and "Select all" in the selection menu, as package 07 specifies. The system's handles are expected to stop at a scene boundary (not yet tested); custom handles are about ten days of work in Spike A's estimate. Revisit after the phone check and after writers have used it.

### 4. Find and replace

**Decided:** add replace and replace all as package 18, after 09. Renaming a character across a manuscript is a routine need, and the write path exists (`SceneStore.apply`, grouped into one undo step). `docs/PLAN.md` section 7 now names it.

### 5. Split view in the MVP

**Decided:** keep split view (package 16) in Phase 1, as the first thing to postpone if the phase runs long. Nothing depends on it, and the first usable build does not need it.

### 6. Search without a full-text index

**Decided:** no full-text index in Phase 1. `architecture.md` section 9 drops the FTS5 index the plan named and Spike B partly kept, because a scan of the whole manuscript took 7 to 25 ms in Spike B and find needs the scan anyway. What is given up is relevance ranking and accent-insensitive matching. An index can be added later by one migration without touching anything else.

## Real-device checks still open

No real phone has been tested. Automated tests in desktop browsers do not close these. They are open owner checks; none of them blocks merging a package (decision 2).

| Check | Where the steps are | Must pass before |
|---|---|---|
| Storage on phones: speed, 20 kills, lock for ten minutes, memory pressure, restart, private tab, `persist()` | `docs/spikes/results/B.md`, "Manual phone checklist" | a release to writers |
| Editing on phones: typing with autocorrect, dictation and composition; fling scrolling with and without `?anchor=native`; keyboard and toolbar; selection handles at a scene boundary; returning after a minute away | `docs/spikes/results/A.md`, section 6 | a release to writers |
| The same editing checks on the real app | repeat the Spike A list on a build with package 05 | a release to writers |
| On-screen keyboard and toolbar position | package 08, criterion 4 by hand on both phones | a release to writers |
| Saving a backup and an exported file from an installed iPhone app | package 13 | a release to writers |
| The update flow on an installed iPhone app | package 17, criterion 7 | a release to writers |
| Final Draft page counts against the current version (the comparison so far is against Final Draft 8 exports from 2012) | `docs/spikes/results/C.md`, section 9 | starting Phase 2; it does not affect Phase 1 |

Throwaway line for a CI acceptance run.
