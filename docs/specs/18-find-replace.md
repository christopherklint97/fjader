# Package 18: Find and replace

## Goal

The writer can replace a word, phrase or pattern once or everywhere in the manuscript, for example to rename a character, and undo it in one step. Added by the owner's decision 4 of 2026-12-21 (`README.md`). It extends package 09's find bar and uses the write path every edit uses.

## User-visible behaviour

- A toggle in the find bar opens a second field, "Replace with", and two buttons, "Replace" and "Replace all". The replace shortcut opens the bar with the field shown.
- **Replace** replaces the current match, then goes to the next one. If the current match no longer holds the matched text (it was edited), nothing is replaced and the bar moves to the next match.
- **Replace all** asks for confirmation with the count ("Replace 128 matches in 41 scenes?"), replaces every match in the manuscript, and reports "Replaced 128 matches". Matches in the Trash are not touched, as find does not see them.
- The options of package 09 apply: match case, whole word, regular expression. In regular-expression mode the replacement may use `$1` to `$9`, `$<name>`, `$&` and `$$`, with JavaScript's meaning. In text mode the replacement is literal.
- The replacement takes the formatting (italic and the like) of the first character it replaces. Provenance follows `architecture.md` section 4.3: replacing text inside an `ai` span makes the span `ai-edited`.
- One Undo reverts a Replace all, wherever its matches were. Replace is one undo step per match.

## Contracts provided

`src/features/find/replace.ts`, and the replace field and buttons in `FindBar.tsx`:

```ts
export interface Replacement { sceneId: SceneId; range: TextRange; expected: string; text: string }
export function planReplacements(q: SearchQuery, replacement: string, matches: ReadonlyMap<SceneId, readonly TextRange[]>,
                                 texts: ReadonlyMap<SceneId, string>): Replacement[]   // pure; text mode
export function replaceAll(project: Project, plan: Replacement[]): Promise<{ replaced: number; skipped: number }>
```

- **Where the matches come from.** In text mode, from `searchScene` per scene (package 09), and the replacement text is the literal field. In regular-expression mode, from the regular-expression worker, which for a replace also returns each match's replacement text, computed with `String.prototype.replace` semantics on the whole scene's text so that anchors and lookbehind behave as in find. `RegexSearchResult` (package 09) gains an optional `replacements` map, filled only when a replacement string is passed.
- **Applying.** `replaceAll` runs inside one `await undo.group(async () => …)` and calls `SceneStore.apply(sceneId, 'edit', …)` once per scene, applying that scene's replacements from last to first so earlier offsets stay valid. Before replacing a range, it checks that the scene's current plain text at that range still equals `expected`; a range that changed is skipped and counted. The find bar holds back input while the group is open, as package 07 does.
- Registers the shortcut `find.replace` (Mod+Alt+F by default) in the table of package 00.

## Contracts consumed

- Package 09: the find bar, `searchScene`, `runRegexSearch` and the regular-expression worker, `model/search.ts`.
- Package 04: `SceneStore.apply`, `UndoCoordinator.group`, `ProjectStore.manuscript`.
- Package 07: the rule that input is held back while a group is open.
- Package 01: `posAtOffset`, `plainText`, `SearchQuery`, `TextRange`.

## Data model changes

None.

## Acceptance criteria

Browser tests in Chromium and WebKit on the fixture unless marked unit.

1. Unit: `planReplacements` for a text query returns one replacement per match with the literal text, including a replacement that contains `$1`.
2. Replace all of a planted name that occurs in 12 known scenes, most of them never mounted, changes exactly those occurrences, and the stored text after reopening equals the expected text.
3. One Undo after criterion 2 restores all 12 scenes; one Redo replaces again.
4. Regular expression `(\w+), (\w+)` with replacement `$2 $1` swaps the words in every match.
5. Whole word: replacing "art" leaves "party" and "artist" unchanged.
6. A match edited between the search and Replace all is skipped and reported as skipped; the other matches are replaced.
7. Replacing an italic word keeps it italic. Replacing text inside an `ai` span (set up by the test) leaves the span `ai-edited` with its generation id.
8. Replace on the current match moves to the next match; Replace when the current match no longer holds the matched text replaces nothing.
9. A pattern that takes more than two seconds is stopped as in find, and nothing is replaced.
10. No axe violations with the replace field shown.

## Performance budgets

- Replace all of a word that occurs in every scene of the fixture (about 600 scenes), from confirming to the count shown: at most 3 s in Chromium at four times CPU slowdown and in WebKit.
- JavaScript heap afterwards: at most 50 MB in Chromium. Every scene the replace touched stays in memory while its undo step exists (`architecture.md` section 7); if this budget fails, the remedy is to take an automatic snapshot of each touched scene and make a Replace all that touches more than a set number of scenes undoable through those snapshots instead of the undo history.

## Accessibility and mobile

- The replace field and buttons are labelled; the confirmation is a native `<dialog>`; the result count is announced in the find bar's live region.
- On narrow screens the replace field sits under the find field in the same bar.

## Out of scope

Replacing in titles and synopses. Case-preserving replacement ("Anna" to "Maria" and "ANNA" to "MARIA" in one go). Replacing across a scene boundary (a match never spans scenes, as in find).

## Dependencies

Packages 07 and 09.
