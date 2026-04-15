# Phase 3–4: EditorState — CodeMirror prose model + zustand frame store

**Branch:** `feature/editor-state`
**Prerequisite:** Phases 1–2 complete (dead code deleted, scanToFrames merged)
**Goal:** Build `editorState.ts` and `frameStore.ts` as shadow state machines that
run alongside DemoV2 without replacing it yet (Phase 5 does the swap).

---

## Context and motivation

DemoV2 manages prose state with three mutable refs:
- `proseRef` — the raw string
- `preparedRef` — Pretext PreparedTextWithSegments
- `proseCursorRef` — `{ row, col }`

Every keypress mutates all three in sequence, with no history. This means:
1. No undo/redo for prose edits
2. Cursor position is a plain ref; any bug silently corrupts it
3. `proseCursor.ts` reimplements text mutation logic that CM already provides

The goal of Phase 3 is to replace these three refs with a single immutable
`EditorState` value from `@codemirror/state`, backed by CM's `history`
extension for undo/redo.

Phase 4 does the same for frames: replaces `framesRef` + `selectedRef` with a
zustand store, adding zundo for undo history.

Both modules are built and fully tested BEFORE Phase 5 touches DemoV2.

---

## Position mapping — the critical invariant

This is where bugs will hide. Document it precisely before writing any code.

### Three coordinate systems in play

```
CM flat pos      row/col (Gridpad)      Pretext cursor
─────────────    ──────────────────     ──────────────────────────────────
pos: number      { row: number,         { segmentIndex: number,
                   col: number }          graphemeIndex: number }
```

### CM ↔ row/col

CM's `Text` object (accessed via `state.doc`) stores text as a rope.
- `doc.line(n)` — 1-indexed, returns `{ from, to, text }` for the nth line
- `doc.lineAt(pos)` — returns the `Line` containing absolute position `pos`

Gridpad `row` is **0-indexed**. So:
- row/col → CM pos: `doc.line(row + 1).from + col`
- CM pos → row/col: `lineAt(pos)` → `{ row: line.number - 1, col: pos - line.from }`

**Edge cases:**
- `col` must not exceed `line.length`. CM allows `col === line.length` (cursor
  at end of line, before the `\n`). Gridpad does too — clamp on read, not on write.
- `doc.line(1)` on an empty doc (`""`) has `from=0, to=0, length=0`. That is
  valid: `{ row: 0, col: 0 }` maps to `pos=0`.
- Multi-line: `"Hello\nWorld"` — line 1 = `"Hello"` (from=0, to=5),
  line 2 = `"World"` (from=6, to=11). The `\n` separator is at pos 5;
  `line.from` for line 2 is 6. So `rowColToPos({row:1, col:0}) = 6` (correct).

### row/col ↔ Pretext segmentIndex

Pretext `prepareWithSegments(text, font, opts)` receives text with `\n`
delimiters. The segments are the source lines split by `\n`.

**Invariant:** `segmentIndex === row` when:
- The text passed to `prepareWithSegments` is exactly `state.doc.toString()`
- There has been no re-preparation with a different string

`graphemeIndex` is the column offset within the visual line as rendered by
Pretext — for ASCII prose this equals `col`, but it is a grapheme cluster
index, not a byte or code-unit index.

**When Pretext wraps a long source line**, it produces multiple
`PositionedLine` records all with the same `segmentIndex` but increasing
`graphemeIndex`. The cursor-to-pixel mapping in DemoV2 already handles this
correctly (lines 204–212 of DemoV2.tsx). `editorState.ts` does not need to
reproduce that logic — it stays in the paint path.

### Summary table

| Gridpad | CM | Pretext |
|---|---|---|
| `row` (0-indexed) | `doc.line(row+1).number - 1` | `segmentIndex` |
| `col` (0-indexed grapheme) | `pos - doc.lineAt(pos).from` | `graphemeIndex` |
| full string | `doc.toString()` | text passed to `prepareWithSegments` |

---

## Step 0 — Install dependencies

```bash
npm install @codemirror/state @codemirror/commands zustand zundo
```

Expected additions to `package.json` dependencies:
- `"@codemirror/state": "^6.6.0"`
- `"@codemirror/commands": "^6.8.0"`
- `"zustand": "^5.0.12"`
- `"zundo": "^2.3.0"`

Verify no DOM is touched at import time:

```bash
node -e "import('@codemirror/state').then(m => console.log('ok', Object.keys(m)))"
```

**Commit:** `chore: install @codemirror/state, @codemirror/commands, zustand, zundo`

---

## Task 1 — `src/editorState.ts` + `src/editorState.test.ts`

### 1a. Write failing tests first

File: `src/editorState.test.ts`

All tests run headlessly under vitest with no jsdom, no DOM mocks needed.
`@codemirror/state` is a pure data structure.

```typescript
import { describe, it, expect } from "vitest";
import {
  createProseState,
  proseInsert,
  proseDelete,
  proseCursorTo,
  proseUndo,
  proseRedo,
  rowColToPos,
  posToRowCol,
  getProseText,
  getCursorPos,
} from "./editorState";
```

#### Group 1 — createProseState

```
it("creates state with given text")
  createProseState("Hello\nWorld")
  getProseText(state) === "Hello\nWorld"

it("creates state with empty string")
  createProseState("")
  getProseText(state) === ""

it("initial cursor is at position 0")
  getCursorPos(state) === 0
```

#### Group 2 — rowColToPos

These are the critical correctness tests. Test them against `state.doc` directly.

```
it("row 0, col 0 → pos 0 for any text")
  rowColToPos(state.doc, 0, 0) === 0

it("row 0, col 5 → pos 5 for 'Hello\\nWorld'")
  state = createProseState("Hello\nWorld")
  rowColToPos(state.doc, 0, 5) === 5

it("row 1, col 0 → pos 6 for 'Hello\\nWorld'")
  // 'Hello' is 5 chars, then \n at pos 5, so 'World' starts at pos 6
  rowColToPos(state.doc, 1, 0) === 6

it("row 1, col 3 → pos 9 for 'Hello\\nWorld'")
  rowColToPos(state.doc, 1, 3) === 9

it("row 0, col 0 → pos 0 for empty string")
  state = createProseState("")
  rowColToPos(state.doc, 0, 0) === 0

it("row 2, col 0 for three-line text")
  state = createProseState("a\nb\nc")
  // line 1: "a" (from=0), line 2: "b" (from=2), line 3: "c" (from=4)
  rowColToPos(state.doc, 2, 0) === 4

it("col at end of line returns pos at end before newline")
  state = createProseState("Hello\nWorld")
  rowColToPos(state.doc, 0, 5) === 5  // 'Hello'.length === 5

it("empty line in the middle")
  state = createProseState("a\n\nc")
  // line 1: "a" (from=0,to=1), line 2: "" (from=2,to=2), line 3: "c" (from=3,to=4)
  rowColToPos(state.doc, 1, 0) === 2
  rowColToPos(state.doc, 2, 0) === 3
```

#### Group 3 — posToRowCol

```
it("pos 0 → row 0, col 0")
  state = createProseState("Hello\nWorld")
  posToRowCol(state.doc, 0) deepEquals { row: 0, col: 0 }

it("pos 5 → row 0, col 5 (end of first line)")
  posToRowCol(state.doc, 5) deepEquals { row: 0, col: 5 }

it("pos 6 → row 1, col 0 (start of second line)")
  posToRowCol(state.doc, 6) deepEquals { row: 1, col: 0 }

it("pos 9 → row 1, col 3")
  posToRowCol(state.doc, 9) deepEquals { row: 1, col: 3 }

it("round-trip: rowColToPos → posToRowCol is identity")
  state = createProseState("Hello\nWorld\nFoo")
  for each (row, col) in [(0,0),(0,3),(0,5),(1,0),(1,2),(2,0),(2,3)]:
    pos = rowColToPos(state.doc, row, col)
    result = posToRowCol(state.doc, pos)
    expect(result).toEqual({ row, col })
```

#### Group 4 — proseInsert

```
it("inserts char at pos, returns new state")
  state = createProseState("Hello")
  state2 = proseInsert(state, 5, "!")
  getProseText(state2) === "Hello!"

it("original state is unchanged (immutability)")
  getProseText(state) === "Hello"

it("inserts at beginning")
  state2 = proseInsert(state, 0, "X")
  getProseText(state2) === "XHello"

it("inserts newline — increases line count")
  state = createProseState("Hello World")
  state2 = proseInsert(state, 5, "\n")
  getProseText(state2) === "Hello\n World"
  state2.doc.lines === 2

it("cursor advances past inserted text")
  state = createProseState("Hello")
  state2 = proseInsert(state, 3, "X")
  // CM selection anchor/head moves to pos 4
  getCursorPos(state2) === 4
```

#### Group 5 — proseDelete

```
it("deletes range from, to (exclusive)")
  state = createProseState("Hello World")
  state2 = proseDelete(state, 5, 6)   // delete the space
  getProseText(state2) === "HelloWorld"

it("deletes across newline — merges lines")
  state = createProseState("Hello\nWorld")
  state2 = proseDelete(state, 5, 6)   // delete the \n
  getProseText(state2) === "HelloWorld"
  state2.doc.lines === 1

it("delete from=to is no-op (empty range)")
  state = createProseState("Hello")
  state2 = proseDelete(state, 2, 2)
  getProseText(state2) === "Hello"

it("cursor moves to 'from' position after delete")
  state = createProseState("Hello World")
  state2 = proseDelete(state, 3, 8)
  getCursorPos(state2) === 3
```

#### Group 6 — proseCursorTo

```
it("moves cursor to given pos")
  state = createProseState("Hello\nWorld")
  state2 = proseCursorTo(state, 7)
  getCursorPos(state2) === 7

it("cursor at pos 0")
  state2 = proseCursorTo(state, 0)
  getCursorPos(state2) === 0

it("cursor at end of doc")
  state = createProseState("Hello")
  state2 = proseCursorTo(state, 5)
  getCursorPos(state2) === 5

it("does not change text")
  state2 = proseCursorTo(state, 3)
  getProseText(state2) === getProseText(state)
```

#### Group 7 — proseUndo / proseRedo

```
it("undo reverts an insert")
  state0 = createProseState("Hello")
  state1 = proseInsert(state0, 5, "!")
  state2 = proseUndo(state1)
  getProseText(state2) === "Hello"

it("undo is no-op on fresh state")
  state = createProseState("Hello")
  state2 = proseUndo(state)
  getProseText(state2) === "Hello"

it("redo re-applies after undo")
  state0 = createProseState("Hello")
  state1 = proseInsert(state0, 5, "!")
  state2 = proseUndo(state1)
  state3 = proseRedo(state2)
  getProseText(state3) === "Hello!"

it("redo is no-op if nothing to redo")
  state = createProseState("Hello")
  state2 = proseRedo(state)
  getProseText(state2) === "Hello"

it("undo multiple inserts in sequence")
  state0 = createProseState("")
  state1 = proseInsert(state0, 0, "A")
  state2 = proseInsert(state1, 1, "B")
  state3 = proseInsert(state2, 2, "C")
  // CM history batches same-direction inserts unless newGroup is forced.
  // After undoing all: should reach ""
  let s = state3
  s = proseUndo(s); s = proseUndo(s); s = proseUndo(s)
  getProseText(s) === ""

it("undo a delete")
  state0 = createProseState("Hello")
  state1 = proseDelete(state0, 0, 1)
  state2 = proseUndo(state1)
  getProseText(state2) === "Hello"
```

#### Group 8 — integration: proseCursor.ts equivalence

These tests confirm that `proseInsert`/`proseDelete` + position converters
produce identical results to the existing `proseCursor.ts` functions, so the
new module is a drop-in replacement.

```
it("insertChar equivalence: single char")
  old = insertChar("Hello world", { row:0, col:5 }, "!")
  // new approach:
  state = createProseState("Hello world")
  pos = rowColToPos(state.doc, 0, 5)
  state2 = proseInsert(state, pos, "!")
  posToRowCol(state2.doc, getCursorPos(state2)) deepEquals old.cursor
  getProseText(state2) === old.text

it("insertChar equivalence: newline")
  old = insertChar("Hello world", { row:0, col:5 }, "\n")
  state = createProseState("Hello world")
  pos = rowColToPos(state.doc, 0, 5)
  state2 = proseInsert(state, pos, "\n")
  posToRowCol(state2.doc, getCursorPos(state2)) deepEquals old.cursor
  getProseText(state2) === old.text

it("deleteChar equivalence: backspace mid-line")
  old = deleteChar("Hello", { row:0, col:5 })
  state = createProseState("Hello")
  pos = rowColToPos(state.doc, 0, 5)
  state2 = proseDelete(state, pos-1, pos)
  posToRowCol(state2.doc, getCursorPos(state2)) deepEquals old.cursor
  getProseText(state2) === old.text

it("deleteChar equivalence: merge lines")
  old = deleteChar("Line 1\nLine 2", { row:1, col:0 })
  state = createProseState("Line 1\nLine 2")
  pos = rowColToPos(state.doc, 1, 0)
  state2 = proseDelete(state, pos-1, pos)
  posToRowCol(state2.doc, getCursorPos(state2)) deepEquals old.cursor
  getProseText(state2) === old.text
```

Run tests — all fail (module doesn't exist yet):
```bash
npm test -- editorState
```

### 1b. Implement `src/editorState.ts`

```typescript
import { EditorState, StateEffect } from "@codemirror/state";
import { history, undo, redo } from "@codemirror/commands";
import type { Text } from "@codemirror/state";

export type { Text };

export interface CursorPos {
  row: number; // 0-indexed source line
  col: number; // 0-indexed grapheme offset within line
}
```

**`rowColToPos(doc: Text, row: number, col: number): number`**

```typescript
export function rowColToPos(doc: Text, row: number, col: number): number {
  // doc.line() is 1-indexed; row is 0-indexed
  const line = doc.line(row + 1);
  return line.from + col;
}
```

Validate: `row` must be in `[0, doc.lines - 1]`. `col` must be in
`[0, line.length]`. Throw `RangeError` with context on violation.

**`posToRowCol(doc: Text, pos: number): CursorPos`**

```typescript
export function posToRowCol(doc: Text, pos: number): CursorPos {
  const line = doc.lineAt(pos);
  return { row: line.number - 1, col: pos - line.from };
}
```

**`createProseState(text: string): EditorState`**

```typescript
export function createProseState(text: string): EditorState {
  return EditorState.create({
    doc: text,
    extensions: [history()],
  });
}
```

**`getProseText(state: EditorState): string`**

```typescript
export function getProseText(state: EditorState): string {
  return state.doc.toString();
}
```

**`getCursorPos(state: EditorState): number`**

```typescript
export function getCursorPos(state: EditorState): number {
  return state.selection.main.head;
}
```

**`proseInsert(state: EditorState, pos: number, text: string): EditorState`**

```typescript
export function proseInsert(state: EditorState, pos: number, text: string): EditorState {
  const tr = state.update({
    changes: { from: pos, insert: text },
    selection: { anchor: pos + text.length },
    // Each call creates a separate history entry so undo works char-by-char
    // (or batched — CM history coalesces adjacent inserts automatically).
    userEvent: "input",
  });
  return tr.state;
}
```

**`proseDelete(state: EditorState, from: number, to: number): EditorState`**

```typescript
export function proseDelete(state: EditorState, from: number, to: number): EditorState {
  if (from === to) return state;
  const tr = state.update({
    changes: { from, to },
    selection: { anchor: from },
    userEvent: "delete",
  });
  return tr.state;
}
```

**`proseCursorTo(state: EditorState, pos: number): EditorState`**

```typescript
export function proseCursorTo(state: EditorState, pos: number): EditorState {
  return state.update({
    selection: { anchor: pos },
  }).state;
}
```

**`proseUndo(state: EditorState): EditorState`**

CM's `undo` command expects a `CommandTarget` (`{ state, dispatch }`). To use
it headlessly, provide a no-op dispatch and capture the new state via a
dispatch shim:

```typescript
export function proseUndo(state: EditorState): EditorState {
  let next = state;
  undo({ state, dispatch: (tr) => { next = tr.state; } });
  return next;
}
```

**`proseRedo(state: EditorState): EditorState`**

```typescript
export function proseRedo(state: EditorState): EditorState {
  let next = state;
  redo({ state, dispatch: (tr) => { next = tr.state; } });
  return next;
}
```

**Exports summary** — `editorState.ts` exports:
- `CursorPos` (type, re-exported for consumers)
- `createProseState`
- `getProseText`
- `getCursorPos`
- `rowColToPos`
- `posToRowCol`
- `proseInsert`
- `proseDelete`
- `proseCursorTo`
- `proseUndo`
- `proseRedo`

**File size target:** ≤60 lines.

### 1c. Verify tests pass

```bash
npm test -- editorState
```

All tests in Groups 1–8 must pass. If the undo/multi-insert test (Group 7,
"undo multiple inserts") fails because CM batches them into one history entry,
fix it by adding `annotations: Transaction.userEvent.of("input.type")` and
calling `proseInsert` with explicit `newGroupDelay: 0` or by marking each
transaction as a distinct history entry using `isolateHistory` annotation.
Do not work around this by adjusting the test — fix the implementation.

### 1d. Commit

```bash
git add src/editorState.ts src/editorState.test.ts
git commit -m "feat: editorState.ts — CM-backed prose state with undo/redo and position converters"
```

---

## Task 2 — `src/frameStore.ts` + `src/frameStore.test.ts`

### Context: what state lives in frameStore

From DemoV2, frame-related state that needs to move into zustand:
- `framesRef` — `Frame[]`
- `selectedRef` — `string | null`
- `activeToolRef` / `activeTool` — `ToolName`
- `dragRef` — ephemeral drag state (does NOT go in zustand — it's transient
  interaction state, not undo-able. Keep in a separate ref or component state.)
- `scrollTop` — owned by the scroll container DOM; pass in on paint, don't store

The store shape:

```typescript
interface FrameStoreState {
  frames: Frame[];
  selectedId: string | null;
  tool: ToolName;
}
```

Actions (plain functions that call `set`):
- `addFrame(frame: Frame): void`
- `removeFrame(id: string): void`
- `updateFrame(id: string, updater: (f: Frame) => Frame): void`
- `selectFrame(id: string | null): void`
- `setTool(tool: ToolName): void`
- `undo(): void`
- `redo(): void`

**What goes in undo history:** `frames` mutations only — `addFrame`,
`removeFrame`, `updateFrame`. Selecting a frame and changing tool are NOT
undo-able (matches user expectation).

### 2a. Write failing tests first

File: `src/frameStore.test.ts`

All tests run headlessly. `zustand` and `zundo` are pure JS — no DOM.
Import the store in test mode using `create` directly, not the singleton.

```typescript
import { describe, it, expect, beforeEach } from "vitest";
import { createFrameStore } from "./frameStore";
import { createFrame } from "./frame";
```

The store is created as a factory function `createFrameStore()` so tests get
a fresh instance per test. The singleton export is a separate line at the
bottom of frameStore.ts.

#### Group 1 — initial state

```
it("initial frames is empty array")
it("initial selectedId is null")
it("initial tool is 'select'")
```

#### Group 2 — addFrame

```
it("adds a frame to the frames array")
  store = createFrameStore()
  f = createFrame({ x:0, y:0, w:100, h:50 })
  store.getState().addFrame(f)
  store.getState().frames.length === 1
  store.getState().frames[0].id === f.id

it("adds multiple frames")
  add f1, f2, f3
  frames.length === 3

it("frames array is replaced (immutable update)")
  ref1 = store.getState().frames
  addFrame(f1)
  ref2 = store.getState().frames
  ref1 !== ref2
```

#### Group 3 — removeFrame

```
it("removes frame by id")
  add f1, f2; remove f1
  frames.length === 1; frames[0].id === f2.id

it("no-op if id not found")
  add f1; remove "nonexistent"
  frames.length === 1

it("removes selected frame and clears selection")
  add f1; selectFrame(f1.id); removeFrame(f1.id)
  selectedId === null

it("removing non-selected frame does not clear selection")
  add f1, f2; selectFrame(f1.id); removeFrame(f2.id)
  selectedId === f1.id
```

#### Group 4 — updateFrame

```
it("updates matching frame by id")
  add f1 at x=0; updateFrame(f1.id, f => ({...f, x:50}))
  frames[0].x === 50

it("no-op if id not found")
  add f1; updateFrame("bad-id", f => f)
  frames[0] === f1  (same reference)

it("returns new array reference on update")
  add f1; ref1 = frames
  updateFrame(f1.id, f => f)
  ref2 = frames
  ref1 !== ref2

it("updates frame at correct position in array")
  add f1, f2, f3; update f2
  frames[0] === f1; frames[2] === f3
```

#### Group 5 — selectFrame

```
it("sets selectedId")
  add f1; selectFrame(f1.id)
  selectedId === f1.id

it("clears selection with null")
  add f1; selectFrame(f1.id); selectFrame(null)
  selectedId === null

it("select is not undo-able")
  add f1; selectFrame(f1.id); undo()
  selectedId === null  (undo removed the addFrame, not the select)
  // Actually: undo() removes addFrame → frames=[], selectedId should also clear
  // because the frame no longer exists. Test this:
  store.getState().frames.length === 0
  store.getState().selectedId === null
```

**Note on the last test:** after undo removes `addFrame`, `selectedId` may
still point to the now-deleted frame id. `frameStore.ts` must handle this:
either zundo's `onSave` callback clears the selection, or the `undo()` action
explicitly resets `selectedId` if the previously-selected frame is no longer
in the restored frames array.

#### Group 6 — setTool

```
it("sets tool")
  setTool("rect")
  tool === "rect"

it("tool is not undo-able")
  setTool("rect"); undo()
  tool === "rect"  (undo doesn't affect tool)
```

#### Group 7 — undo / redo

```
it("undo reverts addFrame")
  add f1; undo()
  frames.length === 0

it("redo re-adds after undo")
  add f1; undo(); redo()
  frames.length === 1
  frames[0].id === f1.id

it("undo is no-op on fresh store")
  undo()
  frames.length === 0  (no crash, no change)

it("redo is no-op if nothing to redo")
  add f1; redo()
  frames.length === 1  (no crash, no change)

it("undo reverts removeFrame")
  add f1; remove f1; undo()
  frames.length === 1
  frames[0].id === f1.id

it("undo reverts updateFrame")
  add f1 at x=0; update f1 to x=50; undo()
  frames[0].x === 0

it("redo re-applies updateFrame")
  add f1 at x=0; update f1 to x=50; undo(); redo()
  frames[0].x === 50

it("undo multiple operations")
  add f1; add f2; add f3
  undo(); frames.length === 2
  undo(); frames.length === 1
  undo(); frames.length === 0

it("redo after multiple undos")
  add f1; add f2
  undo(); undo()
  redo(); frames.length === 1
  redo(); frames.length === 2

it("new action after undo clears redo stack")
  add f1; undo(); add f2
  redo()  // nothing to redo
  frames.length === 1
  frames[0].id === f2.id
```

Run tests — all fail:
```bash
npm test -- frameStore
```

### 2b. Implement `src/frameStore.ts`

#### Structure overview

```typescript
import { createStore, type StoreApi } from "zustand/vanilla";
import { temporal } from "zundo";
import type { Frame } from "./frame";

export type ToolName = "select" | "rect" | "line" | "text";

interface FrameStoreState {
  frames: Frame[];
  selectedId: string | null;
  tool: ToolName;
  addFrame: (frame: Frame) => void;
  removeFrame: (id: string) => void;
  updateFrame: (id: string, updater: (f: Frame) => Frame) => void;
  selectFrame: (id: string | null) => void;
  setTool: (tool: ToolName) => void;
  undo: () => void;
  redo: () => void;
}
```

#### zundo partialize

Only `frames` participates in undo history. `selectedId` and `tool` are
excluded via `partialize`:

```typescript
const store = createStore<FrameStoreState>()(
  temporal(
    (set, get) => ({
      frames: [],
      selectedId: null,
      tool: "select" as ToolName,
      addFrame: (frame) => set((s) => ({ frames: [...s.frames, frame] })),
      removeFrame: (id) => set((s) => ({
        frames: s.frames.filter((f) => f.id !== id),
        selectedId: s.selectedId === id ? null : s.selectedId,
      })),
      updateFrame: (id, updater) => set((s) => ({
        frames: s.frames.map((f) => f.id === id ? updater(f) : f),
      })),
      selectFrame: (id) => set({ selectedId: id }),
      setTool: (tool) => set({ tool }),
      undo: () => {
        const temporalStore = (store as unknown as { temporal: StoreApi<{ undo: () => void }> }).temporal;
        temporalStore.getState().undo();
        // After undo, clear selection if selected frame no longer exists
        const { frames, selectedId } = get();
        if (selectedId !== null && !frames.find((f) => f.id === selectedId)) {
          set({ selectedId: null });
        }
      },
      redo: () => {
        const temporalStore = (store as unknown as { temporal: StoreApi<{ redo: () => void }> }).temporal;
        temporalStore.getState().redo();
      },
    }),
    {
      partialize: (state) => ({ frames: state.frames }),
    },
  ),
);
```

**Note on accessing `store.temporal`:** zundo attaches `.temporal` to the
store reference. The exact API for vanilla zustand with zundo is:
```typescript
import { useStore } from "zustand/vanilla";
const temporalState = (store as TemporalStore).temporal.getState();
temporalState.undo();
```
Look up the exact accessor pattern from zundo 2.3 docs. The key is that
`temporal` is a `StoreApi` attached to the outer store.

#### Factory function for testing

```typescript
export function createFrameStore(): StoreApi<FrameStoreState> {
  // identical creation logic, returns a fresh store
  return createStore<FrameStoreState>()(temporal(...));
}

// Singleton for app use
export const frameStore = createFrameStore();
```

#### Deriving helpers for consumers

```typescript
export function getFrames(store: StoreApi<FrameStoreState>): Frame[] {
  return store.getState().frames;
}
```

**File size target:** ≤80 lines (the temporal middleware setup is verbose).
If it exceeds 80 lines, extract the `createTemporalStore` boilerplate into
a helper.

### 2c. Verify tests pass

```bash
npm test -- frameStore
```

If zundo's API for `undo`/`redo` inside a vanilla store differs from what's
coded above, consult `node_modules/zundo/dist/index.js` to find the correct
access pattern. Do not guess — read the source.

### 2d. Commit

```bash
git add src/frameStore.ts src/frameStore.test.ts
git commit -m "feat: frameStore.ts — zustand+zundo frame state with undo/redo"
```

---

## Task 3 — Full suite regression check

Run the full test suite to confirm nothing was broken:

```bash
npm test
```

Expected: all pre-existing tests still pass (currently 376 + however many
Phase 1–2 changes added). New tests from this phase: ~50 in editorState.test.ts
+ ~40 in frameStore.test.ts.

If any pre-existing test fails, fix it before committing. Do not skip tests.

**Commit:** `test: verify full suite passes after Phase 3–4 additions`

---

## Task 4 — Wire up in DemoV2 (smoke check only, no behavior change)

This is the ONLY DemoV2 change in Phase 3–4. It is a read-only smoke check:
add the stores alongside existing refs without removing any refs yet.

In `DemoV2.tsx`, after the existing ref declarations (around line 78):

```typescript
// Phase 3 shadow: editorState mirrors proseRef
import { createProseState, rowColToPos, posToRowCol } from "./editorState";
import { frameStore } from "./frameStore";

// Inside DemoV2():
const proseStateRef = useRef(createProseState(""));
```

In `loadDocument()`, after setting `proseRef.current`:
```typescript
proseStateRef.current = createProseState(proseText);
```

After each prose mutation (Backspace / Enter / char insert in the keydown
handler), mirror the mutation into `proseStateRef`. Example for insert:
```typescript
const pos = rowColToPos(proseStateRef.current.doc, cursor.row, cursor.col);
proseStateRef.current = proseInsert(proseStateRef.current, pos, e.key);
```

After each frame mutation (drag move, resize, draw, delete), mirror into
`frameStore`:
```typescript
frameStore.getState().updateFrame(drag.frameId, () => finalFrame);
```

**Assert in DEV mode that the two representations stay in sync:**
```typescript
if (import.meta.env.DEV) {
  const cmText = getProseText(proseStateRef.current);
  if (cmText !== proseRef.current) {
    console.error("[editorState] drift:", { cm: cmText, ref: proseRef.current });
  }
}
```

This smoke check is NOT the Phase 5 swap. Do not remove any existing refs.
The DEV assertion is how we'll know the new state is ready to be primary.

**Commit:** `feat: shadow editorState + frameStore in DemoV2 (mirror only, no behavior change)`

---

## Dependency notes

### `@codemirror/state` headless usage

CM's `EditorState` is a frozen object. `state.update({...})` returns a
`Transaction`. `tr.state` is the new `EditorState`. No views, no DOM.

The `history()` extension is registered at `createProseState` time. History
state is stored inside the `EditorState` itself (as a CM state field), so
passing state through a React ref works correctly.

### `zustand` vanilla store (no React)

`createStore` from `"zustand/vanilla"` — no React dependency.
`store.getState()` returns current state. `store.setState(partial)` updates.
`store.subscribe(fn)` for React integration (Phase 5 will use `useStore`).

### `zundo` 2.3 with vanilla zustand

```typescript
import { temporal } from "zundo";
import { createStore } from "zustand/vanilla";

const store = createStore(temporal(stateCreator, { partialize }));
// Access undo/redo:
const { undo, redo } = store.temporal.getState();
```

zundo wraps the creator and adds `.temporal` property to the returned store.
The `undo()` and `redo()` functions live on `store.temporal.getState()`, not
on the main store state. The wrapper in `frameStore.ts` exposes them as
top-level actions for convenience.

---

## File checklist

| File | Status after Phase 3–4 |
|------|------------------------|
| `src/editorState.ts` | NEW — CM prose wrapper, ~60 lines |
| `src/editorState.test.ts` | NEW — ~120 lines, all headless |
| `src/frameStore.ts` | NEW — zustand+zundo store, ~80 lines |
| `src/frameStore.test.ts` | NEW — ~100 lines, all headless |
| `src/DemoV2.tsx` | MODIFIED — shadow mirror only, +~30 lines |
| `src/proseCursor.ts` | UNCHANGED — deleted in Phase 5 |
| `package.json` | MODIFIED — 4 new dependencies |

---

## Success criteria for this phase

1. `npm test -- editorState` — all tests pass, no DOM mock needed
2. `npm test -- frameStore` — all tests pass, no DOM mock needed
3. `npm test` — full suite passes, no regressions
4. DemoV2 DEV console shows no drift errors when editing prose or dragging frames
5. `src/editorState.ts` ≤ 60 lines
6. `src/frameStore.ts` ≤ 80 lines
7. No `any` in new code (use `@ts-expect-error` with comment if zundo types require it)
