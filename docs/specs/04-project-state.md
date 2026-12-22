# Package 04: Project state and library

## Goal

The main-thread state that every feature reads and writes (the four stores of `architecture.md` section 7), the library screen where projects are created and opened, and the project screen's layout with a named place for each later feature.

## User-visible behaviour

- **Library.** On first start the writer sees an empty library with "New project". Creating a project asks for a title and a language (preset to the browser's language) and opens it. The library lists projects by most recent change with title, word count and date. Each project can be opened, renamed, and deleted after a confirmation that names the project. "Restore from backup" takes a `.fjader` file and adds it to the library as a separate project named "<title> (restored <date>)"; it never replaces an existing project. The restored project keeps the last backup date stored in the file, which is when that backup was made. A file that is not a Fjäder backup, or one made by a newer version of the app, is refused with a message that says which.
- **Start.** Starting the app opens the project that was open last, at the last caret position. If there is none, the library opens. Only a project left open when the app was closed counts: `fjader.lastProject` is cleared when the writer leaves the project (back to the library, "Close project") or deletes it.
- **Project screen.** A top bar with the project title, a save indicator ("Saved", "Saving…", or an error), and a menu with "Close project". The text area is empty until package 05.
- **Saving.** The save shortcut flushes storage and shows "All changes saved". There is no manual save otherwise.
- **Second tab.** Opening a project that is open elsewhere shows "This project is open in another tab or window. It will open here when you close it there."
- **Storage problems.** Each `StorageError` code has one screen or notice, as in `architecture.md` section 12.

## Contracts provided

All in `src/project/` unless noted. The interfaces of `SceneStore`, `UndoCoordinator` and `Navigator` are in `architecture.md` sections 7 and 8.5 and are not repeated.

```ts
export function openProject(id: ProjectId, create?: NewProject): Promise<Project>
export interface Project {
  storage: StorageClient
  profile: FormatProfile
  store: ProjectStore
  scenes: SceneStore
  undo: UndoCoordinator
  navigator: Navigator
  close(options?: { discard?: boolean }): Promise<void>   // see the rule on closing below
}
export function useProject(): Project      // React context, available inside ProjectScreen

export interface ProjectStore {
  meta(): ProjectMeta
  setMeta(patch: Partial<ProjectMeta>): Promise<void>
  node(id: NodeId): NodeRow | undefined
  children(parentId: NodeId | null): readonly NodeRow[]      // live, ordered
  trashed(): readonly NodeRow[]                              // nodes with trashed_at set
  manuscript(): readonly SceneId[]                           // manuscript order
  indexOf(sceneId: SceneId): number                          // place in manuscript order, -1 if not in it
  stats(sceneId: SceneId): SceneStats                        // live while the scene is loaded, cached otherwise
  totalWords(): number

  createScene(parentId: NodeId | null, after: NodeId | null, init?: { title?: string; doc?: PMNode }): Promise<NodeRow>
  createFolder(parentId: NodeId | null, after: NodeId | null, title?: string): Promise<NodeRow>
  update(id: NodeId, patch: NodePatch): Promise<void>
  move(id: NodeId, parentId: NodeId | null, after: NodeId | null): Promise<void>
  trash(id: NodeId): Promise<void>
  restore(id: NodeId): Promise<void>
  purge(ids: NodeId[]): Promise<void>
  importNodes(nodes: NewNode[]): Promise<void>

  splitScene(at: Position): Promise<SceneId>                 // returns the new scene
  mergeWithPrevious(sceneId: SceneId): Promise<void>

  subscribe(listener: () => void): () => void
  version(): number                                          // changes whenever anything above changes
}
```

Rules:

- Every tree method changes memory first, notifies subscribers, then calls storage. If storage rejects, the store reloads the tree and rethrows.
- `move` rejects a move of a folder into itself or its descendants.
- **Split** creates a new scene directly after the original holding everything from the position onward, waits for storage to confirm it, and only then removes that text from the original with origin `structure`. The position is first moved to the nearest block boundary at or before it if it is inside a block quote; inside a paragraph the paragraph is split.
- **Merge** takes a `pre-merge` snapshot of both scenes (ignoring `not-implemented` until package 11), appends the scene's blocks to the previous scene in manuscript order with origin `structure`, awaits `flush()`, then empties the scene with origin `structure` only if its document still equals what was copied, and trashes it. If the scene changed meanwhile (text typed during the flush), it is neither emptied nor trashed: the merge rejects with `io` (a `SceneChangedError`, which the UI tells apart from other `io` failures, where nothing was copied), and the previous scene keeps the copied text.
- Both orders mean that an interruption can duplicate text but never lose it.
- After a split or a merge, and after `trash` or `purge`, the store calls `undo.clear()` with the scenes involved (for a folder, every scene below it), which applies the reset rule of `architecture.md` section 8.5.
- `purge` first has the SceneStore release the scenes being deleted (documents destroyed, held updates dropped), then calls `purgeNodes`.
- `stats` for a loaded scene is recomputed from its document at most every 250 ms while it changes; `scene-stats` events from storage update the cached values.

**SceneStore, UndoCoordinator, Navigator**: implemented as specified. Additional rules:

- `SceneStore` forwards every Yjs update whose origin is not `load` to `storage.appendUpdate` with the next sequence number and holds it until `durable` or `discarded`. On the storage client's `restarted` event it re-sends every held update with its original sequence number, in order (section 6.4, step 8). The restart itself belongs to the storage client; the SceneStore never restarts the worker.
- Each scene's `Y.UndoManager` tracks the binding's origin and `edit`, not `structure` or `load`, with a capture timeout of 500 ms. The `UndoCoordinator` follows section 8.5: entries on `stack-item-added` only, `stopCapturing()` on the other managers when the edited scene changes, and an asynchronous `group`.
- `project.close()`, and the callbacks this package registers with `onHidden` and `beforeReload` (`platform/lifecycle.ts`), call `storage.flush()`.
- `project.close()` keeps the SceneStore listening until no update is held: it flushes, and while updates are still held (a `restarted` during the flush re-sends them) it waits and flushes again, up to five times. Only then does it destroy the stores and close storage. If updates are still held, or saving has `stopped`, it rejects with `io` and the project stays open, so that the "not being saved" notice and its download stay available. `close({ discard: true })` closes without waiting; the screen offers it only after the writer chose to leave.
- `UndoCoordinator`: entries come only from `stack-item-added` events of type `undo` whose origin is not the manager itself, so a manager's own undo or redo (the binding's command) adds none. Groups that overlap in time, nested or not, share one entry, pushed when the last of them ends; `undo()` and `redo()` wait until no group is open.

**Additions to the interfaces of `architecture.md` sections 7 and 8.5.** Nothing there changes; these members are added, in `src/project/types.ts`:

- `SceneStore.mount(sceneId, editor: MountedScene): () => void`. A pane registers the editor of a mounted scene; `apply` with origin `edit` on that scene calls `editor.apply(edit)` so the change runs through the editor. Origin `structure` never goes through the editor (the binding's own transactions are tracked by the undo manager); it is written to the `Y.Doc` with the binding's `updateYFragment`, which the mounted editor then shows.
- `SceneStore.saveProblem()`: what lies behind `saveState() === 'error'` (`retrying`, `invalid` with the scene ids, `storage` with code `corrupt` or `quota`, or `stopped`), for the notice or screen of section 12. A `write-error` with code `corrupt` or `quota` (with or without a scene) is lasting: `corrupt` stays for the session, `quota` clears on the next `durable`. A `write-error` naming no scene while nothing is held leaves the state as it is. The same object is returned while the problem is unchanged.
- `SceneStore.onChange(listener)`, `liveStats(sceneId)`, `loadedTexts()`: what the ProjectStore's live statistics and the "not being saved" download read.
- `SceneStore.drop(sceneIds)` (documents destroyed and held updates dropped, before a purge) and `destroy()`.
- `Navigator.subscribe(listener)`: called after `goTo`, `back` and `forward`, so that back and forward buttons can follow `canGoBack` and `canGoForward`, and after `report` when the reported scene differs from the current one, so that a panel can follow the caret from scene to scene (package 11). Not called for a report within the same scene.
- `Navigator.sync()` and `Navigator.onSync(listener)` (package 06): a pane reports the caret a moment after it moves; `sync()` asks every pane to report at once, so that a command that cuts at the caret (split) reads the caret's place. `onSync` registers the pane's hook.
- `createProject(storage, meta, options)` in `src/project/project.ts` builds the four stores over a storage client that is already open; `openProject` calls it, and unit tests call it with the memory client.
- `openProject(id, create?, options?)`: the optional third argument takes the client to use, an `onLockWaiting` callback (for the second-tab notice) and an `AbortSignal` (leaving the screen while waiting for the lock closes the client). An abandoned open rejects only once what it opened is closed; the screen counts it as a project being closed, so the library and the next open wait for it.
- `ui/Menu.tsx` (a menu behind a button, on the `popover` attribute) and `MenuItem`, which the project menu items of packages 13 and 14 render. `ui/Dialog.tsx` focuses an element marked `data-autofocus` when it opens.

**Screens and regions**, in `src/app/`:

- `LibraryScreen.tsx`, including "Restore from backup", which calls `open({ projectId: newProjectId(), importFrom, importTitle })` with the "(restored <date>)" title, so that the rename does not count as a change since the backup. It has two empty places filled later: `features/import/ImportEntry.tsx` (package 15) and `features/backup/StorageSettingsEntry.tsx` (package 13).
- `ProjectScreen.tsx` lays out named regions and renders one component in each. This package creates each component as a stub that renders nothing; the owning package replaces the file.

  | Region | Component file | Package |
  |---|---|---|
  | sidebar (bottom sheet when narrow) | `features/tree/TreePanel.tsx` | 06 |
  | main | `editor/EditorPanes.tsx` | 05, 16 |
  | toolbar | `features/toolbar/Toolbar.tsx` | 08 |
  | top bar, right | `features/targets/TargetsIndicator.tsx` | 12 |
  | top bar, navigation | `features/navigation/NavigationControls.tsx` | 10 |
  | overlay | `features/find/FindBar.tsx` | 09 |
  | side panel (bottom sheet when narrow) | `features/search/SearchPanel.tsx`, `features/snapshots/SnapshotsPanel.tsx` | 09, 11 |
  | project menu items | `features/export/ExportMenuItem.tsx`, `features/backup/BackupMenuItems.tsx` | 14, 13 |

- `app/StorageErrorScreen.tsx` and `app/SaveIndicator.tsx`. A lasting storage failure while a project is open (`SaveProblem` `storage`: `corrupt` or `quota`) shows the "not being saved" notice with that failure's explanation and the download of the text in memory.
- Leaving a project whose `close()` rejects (changes still held, or saving stopped) does not lose them: the project stays open in the page (`app/closing.ts`), the library shows "Changes to “<title>” could not be saved" with "Download your text", "Open project" (which shows the same project again) and "Discard changes" (`close({ discard: true })`).
- The raw database download that section 12 lists for `corrupt`, `migration-failed` and `newer-schema` is not in this package: it needs a storage method that reads the project's file without opening it, which belongs with the backup export. Package 13 adds it to the storage client and a "Download the project file" action to `StorageErrorScreen`; until then those screens offer restore from a backup (and, for `newer-schema`, updating).
- "Restore from backup" refuses a file over 512 MB before reading it (storage imports from bytes in memory). Deleting tells a project open elsewhere (its Web Locks are held) from a failure to remove it.

## Contracts consumed

- Package 01: all model types and functions.
- Package 03: `createStorageClient`, `listProjects`, `deleteProject`. Until package 03 merges, this package's unit tests use `src/storage/testing/memory-client.ts`, a `StorageClient` over in-memory maps written here, whose `restart()` emits `restarted` and which can be told to emit `write-error` and `discarded`; it stays as the test double for every later package's unit tests.
- Package 00: lifecycle, shortcuts, router, `ui/panels.ts`.

## Data model changes

None. Writes `meta.last_position` through `setMeta`, and the `localStorage` key `fjader.lastProject`.

## Acceptance criteria

1. Unit: after any sequence of 500 random tree operations, the store's `children` and `manuscript` equal those computed from the rows the memory client holds.
2. Unit: a storage rejection during `move` leaves the store equal to storage.
3. Unit: `splitScene` in the middle of a paragraph yields two scenes whose plain texts joined equal the original; when storage rejects the creation, the original is unchanged.
4. Unit: `mergeWithPrevious` yields one scene with both texts in order and marks intact, and the other scene in the Trash. Text typed in that scene during the flush is kept and the scene is not trashed.
5. Unit: typing in scene A, then B, then A, with less than 500 ms between the changes, gives three undo steps; `undo()` three times reverts them newest first (the second change in A first, then B, then the first change in A) and returns the position of each; `redo()` restores them; a new edit clears redo.
6. Unit: edits made inside `await undo.group(async () => …)` to three scenes, one of which is not loaded when the group starts and is loaded by `SceneStore.apply` inside it, are reverted by one `undo()`. Typing in one of those scenes less than 500 ms before the group, and again less than 500 ms after it, gives separate steps before and after the group's step.
7. Unit: after a split, `undo()` does not bring back the moved text, and an edit made in the original scene before the split is no longer in the history (nothing is reverted into the wrong scene). An entry that named the split scene and another scene is removed whole, together with the other scene's history. The history of a scene not involved is unchanged. The same holds for a merge and for trashing a scene.
8. Unit: `SceneStore.apply` on a scene that is not mounted changes its document and produces a stored update; the same call on a mounted scene changes the editor's document. (The second half is tested in package 05.)
9. Unit: a scene with undo history or with updates that are not yet durable is kept in memory after `release`; a scene with neither is destroyed and `closeDoc` is sent.
10. Unit: after a `restarted` event from the memory client, every update that was not durable is sent again with its original sequence number, in order; a `discarded` event drops the held updates of that scene; purging a scene with updates still held sends no further update for it.
11. Browser, both engines: create a project, close the tab, reopen the app; the project opens directly. Rename and delete work from the library.
12. Browser: the second-tab notice appears, and the project opens when the first tab is closed.
13. Browser: restoring the fixture file adds a project with a new id whose tree and text equal the fixture's. Restoring a renamed text file, a truncated backup and an unrelated SQLite database each shows "This file is not a Fjäder backup" and adds nothing to the library or to storage. Restoring a file with a higher schema version shows "This backup was made with a newer version of Fjäder" and adds nothing.
14. Browser: with OPFS removed, the app shows the "cannot store projects" screen.
15. Browser: the library and project screens have no axe violations.

## Performance budgets

- Contributes to "open project to an editable cursor": from navigation to `openProject` resolved (tree in memory) at most 500 ms on the fixture at four times CPU slowdown in Chromium. Package 05 proves the full budget.
- `ProjectStore` methods that read (`children`, `manuscript`, `indexOf`) do no work proportional to the tree after the first call following a change; the unit test asserts `manuscript()` returns the same array until `version()` changes.

## Accessibility and mobile

The library is a list of buttons with an actions menu per project; all actions work by keyboard and by touch. The save indicator is a polite live region that announces changes of state, not every save. Regions collapse to sheets under 720 CSS px.

## Out of scope

The editor, the tree interface, and every feature component (stubs only). Undo of structure commands.

## Dependencies

Packages 00 and 01. Package 03 for the browser tests; unit work can proceed against the memory client while 03 is in progress.
