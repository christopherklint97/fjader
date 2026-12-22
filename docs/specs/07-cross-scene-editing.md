# Package 07: Editor, cross-scene editing

## Goal

Scene boundaries stop being walls for the keyboard and the mouse: the caret moves across them with every movement key, a selection can span scenes, and copy, cut, paste, delete and formatting work on such a selection. This is `architecture.md` section 8.3.

## User-visible behaviour

- **Caret movement.** Left and Right at the edge of a scene, Up and Down on its first or last line (the caret keeps its horizontal position), word movement, line start and end, Page Up and Page Down, and document start and end all carry the caret into the neighbouring scene as if the text were continuous. Moving into a scene that is not mounted mounts it first.
- **Backspace and Delete at a boundary.** Backspace at the very start of a scene moves the caret to the end of the previous scene and deletes nothing. Delete at the very end moves to the start of the next scene.
- **Selecting.** Dragging with a mouse from one scene into another, Shift with any movement key, and Shift with a click extend the selection across scenes. Dragging near the top or bottom edge of the view scrolls it. The selection looks the same inside and across scenes.
- **Select All.** The first use selects the scene holding the caret; the second selects the whole manuscript.
- **Editing a selection that spans scenes.** Typing replaces it; Backspace, Delete and Cut remove it; Paste replaces it; the four text style commands apply to all of it. Text is removed from each scene it touches. Scenes are never removed and the two ends are not joined: a scene whose text was wholly selected is left empty. The caret ends where the selection began. One Undo reverts the whole change.
- **Copy and Cut** put plain text and formatted text on the clipboard, for selections of any size, including the whole manuscript.
- **Paste** inserts into the scene holding the caret. Pasted content that came from several scenes arrives as consecutive paragraphs in that one scene.
- **Touch.** A selection made with the system's handles stays within one scene. The selection menu offers "Select scene" and "Select all". A tap ends a selection across scenes; a swipe, which scrolls, keeps it.

## Contracts provided

Inside `src/editor/`; the `EditorPane` interface does not change.

- `selection/` holds the `ProjectSelection` state, the decorations that draw it, the mouse handlers and the auto-scroll.
- `keys/` holds the boundary rules for every movement key.
- `clipboard/` builds and reads clipboard data.
- `EditorPane.selection()` now returns cross-scene selections, `setSelection()` accepts them, and `run()` applies the four mark commands to them. Block commands on a cross-scene selection return `false`.

**Clipboard formats.**

- `text/plain`: blocks separated by one empty line; scenes separated the same way; a scene break as a line containing `#`.
- `text/html`: `<div data-fjader="1">` containing the blocks as the schema's DOM output, including `data-prov` and `data-gen` on provenance spans. Reading it back through the schema preserves provenance (`architecture.md` section 4.3, rule 4).

**Editing through the stores.** Every change to a cross-scene selection is made with `SceneStore.apply(sceneId, 'edit', …)` for each scene, all awaited inside one `await UndoCoordinator.group(async () => …)` (`architecture.md` section 8.5), itself inside `SceneStore.together`, which sends the updates of every scene to storage in one message. Storage writes them in one database transaction, each scene's part in its own savepoint. What is guaranteed:

- After a crash or a lost transaction, storage holds all of the change or none of it.
- When storage refuses one scene's part (it can never be stored as sent), or that part's write fails (a full disk can fail one savepoint), the other scenes' parts are still stored. A refused part is never stored and is reported as a save problem for that scene; a failed part is kept in memory and retried. Until a retry succeeds, and for good if the app closes first, storage holds the change in some scenes and not in others.
- The editor shows the whole change throughout, and one Undo reverts it in every scene.

Undo and redo of such a change are stored the same way.

**Before anything changes.** Every scene the change touches is loaded and read first. Nothing is changed, the writer is told why in a message, and the selection stays when:

- a scene cannot be loaded, or cannot be read (from a newer version of the app, or damaged);
- a cut's clipboard write fails;
- the scenes are not ready within 10 seconds (a slow load, a clipboard write that never finishes).

The change is also refused, and the selection ended, when the selection stops holding while its scenes load: a scene moved into, out of or inside it, or any scene it touches changed (a word composed or autocorrected there meanwhile, a snapshot restored, a find and replace). What was typed there stays.

**While a change is stored.** From the key press until the change is stored in every scene, the writer's input waits rather than going to the page: key presses, paste, copy, cut, input without a key press (a phone's keyboard, dictation) and the menu's commands. When the change is done they are applied in order, where the caret is then. When the change is refused or fails they are dropped, with the message that says why, since they were meant for a place the change did not make. Movement keys that must load a scene first hold input the same way, so that keys typed after Ctrl+End land at the end. Drops are refused meanwhile. In practice the wait lasts as long as loading the unmounted scenes the selection touches.

Two kinds of input cannot wait, since the browser applies them to the page itself: a composition (an input method's word) and a replacement (autocorrect, a spelling suggestion). They go to the page at once. When one changes a scene the waiting change touches, the change is refused, as above, so the typed text is kept.

Every wait has the 10-second limit: a scene's load for a movement or Select All, a cut's clipboard write, an undo. After it the writer is told, the input that waited is dropped, and typing works again. A copy does not hold input; only its clipboard write waits. A cut inside one scene that waited removes the text only when the scene and its selection are unchanged once the clipboard is written; otherwise the text is copied but not cut, and the writer is told.

**Selections that stop holding.** A selection across scenes ends when an end scene leaves the manuscript, when the scenes between its ends change (a scene moved into, out of or inside it), and when an end scene that is not mounted changes elsewhere.

**Keys.** Alt with a letter is a command outside Apple systems and does not type over a selection; Shift+Delete there is Cut and goes through the browser's cut event, so the clipboard is written first. Left and Right step over a whole character (an emoji, a flag, a letter with its accent), and word movement never stops inside one.

**Composed input.** A composition (an input method, a dead key) that starts over a cross-scene selection works in its own scene while it lasts. Its text is what its steps inserted there, not a comparison of the scene before and after. Compositions that start before its text has replaced the selection join it (Korean syllables back to back), and the writer's other input waits from its start until the replacement is stored, so a space typed as it ends follows the word. When it ends, its text replaces the selection, as one undo step together with the composition itself; the selection's scenes are loaded while the writer composes. When the selection stops holding meanwhile (a scene in it changed elsewhere, the writer changed the selection, the composition went outside the selection), nothing else is changed: the composed text stays where it was typed and the writer is told. A composition that ends without changing its scene leaves the selection.

**Failures.** A failed copy or a refused cut says so in a message and keeps the selection. The announcement of a selection's size is cleared when the selection ends.

## Contracts consumed

- Package 05: the pane, slots, mounting and pinning (both ends of a cross-scene selection are pinned), the DOM contract.
- Package 04: `SceneStore.apply`, `UndoCoordinator.group`, `ProjectStore.manuscript`.
- Package 01: `model/text.ts`, the schema's DOM parse and output.

## Data model changes

None.

## Acceptance criteria

Browser tests in Chromium and WebKit. Criteria 1 to 8 repeat the checks Spike A's `measure/functional.mjs` passed, now against stored documents.

1. From the last character of a scene, Right moves the caret to the first character of the next scene; Left reverses it. From the last line, Down moves to the first line of the next scene at the nearest horizontal position; Up reverses it.
2. Each of these does the same across a boundary as inside a scene: word left and right, line start and end, Page Up, Page Down, document start, document end.
3. Backspace at the start of a scene deletes nothing and leaves the caret at the end of the previous scene; a second Backspace deletes that scene's last character.
4. A mouse drag from the middle of one scene to the middle of the scene after next selects exactly the text between, and `selection()` reports the two positions.
5. Shift+Down repeated from one scene into the next extends the selection across the boundary; Shift+Up shrinks it back.
6. Copying a cross-scene selection puts on the clipboard plain text equal to the text computed from the stored documents. Select All twice then Copy yields the whole manuscript, 1.7 million characters on the fixture.
7. Typing a character over a selection spanning three scenes leaves the first scene ending with that character, the middle scene empty, and the third scene starting after the selection's end; all three scenes still exist.
8. One Undo after criterion 7 restores all three scenes; one Redo applies the change again. The same holds when the middle scenes were not mounted, so the change had to wait for them to load.
9. Toggling bold on a cross-scene selection marks the selected text in every scene it touches, including a scene that is not mounted.
10. Copying text that carries an `ai` provenance mark (set up by the test) and pasting it into another scene yields text with the same mark and generation id. Pasting the same words from a plain-text clipboard yields unmarked text.
11. Dragging a selection to the bottom edge scrolls the view and keeps extending the selection into scenes that mount during the drag.
12. Scrolling 60,000 px away with a cross-scene selection active keeps both end scenes mounted; scrolling back shows the selection unchanged.
13. On a touch viewport, the selection menu offers "Select scene" and "Select all", and both produce the stated selection.

## Performance budgets

- Keystroke latency with a cross-scene selection present elsewhere in the document stays within the package 05 thresholds.
- Select All twice followed by Copy on the fixture completes within 500 ms at four times CPU slowdown, the same as deleting across 50 scenes. The first figure was 200 ms, from Spike A's 7 to 19 ms unthrottled, but Spike A held every scene in memory as plain text. Here most scenes are read from storage and converted from their stored documents: the storage worker's part alone took 170 to 230 ms in CI, and the whole copy 290 to 420 ms. The data model does not change for this.
- Deleting a selection that spans 50 scenes completes within 500 ms.

## Accessibility and mobile

- Every operation here is a keyboard operation first.
- The selection is exposed to assistive technology only inside the scene with focus; an announcement states the size of a cross-scene selection when it changes ("Selected 3 scenes, 4,210 words").
- Touch behaviour is as stated. Whether system handles really stop at the boundary is an open real-device check (`README.md`).
- Phone checks for composed and keyboard input, simulated in unit tests and Chromium only so far: the order of composition events from Gboard and the iOS keyboards over a cross-scene selection, including Gboard recomposing a word next to the caret and Korean and Japanese input; iOS autocorrect and spelling suggestions (`insertReplacementText`) while a change waits; dictation; and Enter on an iPhone over a cross-scene selection (see "Later").

## Out of scope

Custom selection handles on touch. Dragging selected text to move it across scenes (inside one scene the browser's behaviour stays). Joining scenes by deleting across a boundary. Block commands on a cross-scene selection. Find and replace (package 18).

## Later

- Select All then Delete leaves the last scene's trailing scene break in place.
- In right-to-left text, Left at the start of a scene goes to the previous scene rather than the next.
- Enter on an iPhone over a cross-scene selection may add a second paragraph break: ProseMirror sends its own Enter about 200 ms after the key on iOS unless it sees the page change, and the pane has already handled the key's input event. Needs a phone to confirm.
- A paste right after a cut that is still waiting for its clipboard write reads the clipboard at once, so it can insert what was on the clipboard before the cut. The caret also returns to the cut's start afterwards, even after a click elsewhere.

## Dependencies

Package 05.
