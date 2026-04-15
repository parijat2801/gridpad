# Phase 5–7: DemoV2 Rewrite + Z-order + Cleanup

**Parent plan:** `2026-04-15-architecture-refactor.md`

**Prerequisite:** Phase 3 has produced `src/editorState.ts` (CM-backed prose
state) and Phase 4 has produced `src/frameStore.ts` (zustand frame store).
Both modules are fully tested in isolation before this plan begins.

**Branch:** `feature/demo-rewrite`

**Target:** DemoV2.tsx < 150 lines. 1 ref (canvasRef). 0 business logic.

---

## What we are replacing

DemoV2.tsx currently has:
- 18 refs (`framesRef`, `proseRef`, `preparedRef`, `metaRef`, `selectedRef`,
  `dragRef`, `cwRef`, `chRef`, `sizeRef`, `activeToolRef`, `proseCursorRef`,
  `blinkRef`, `textEditRef`, `lastClickRef`, `drawPreviewRef`,
  `textPlacementRef`, `fileHandleRef`, `autosaveTimerRef`, `regionsRef`,
  `prosePartsRef`)
- 13 fire-and-forget mutation sites (direct `.current =` writes scattered
  across every handler)
- A 90-line `paint()` function inline in the component
- A 100-line keyboard handler inline in the component
- Mouse handlers that contain resize math, drag math, and hit-test logic
- `findFrameById`, `replaceFrame`, `buildTextCells` utility functions defined
  inside the component

After Phase 3–4, the stores absorb most of that state. This plan extracts the
remaining logic into two new modules (`editorDispatch.ts`,
`canvasRenderer.ts`) and shrinks DemoV2.tsx to a thin event-wiring shell.

---

## Phase 5 — Unified dispatch + DemoV2 rewrite

### Step 5.1 — src/canvasRenderer.ts

Extract `paint()` out of DemoV2 into a pure function that takes all state as
parameters. This is the safest first move — it has no side effects and can be
verified by the existing visual/snapshot tests.

**File:** `src/canvasRenderer.ts`

#### What it does

```
paintCanvas(ctx, state: RenderState): void
```

`RenderState` is a plain object assembled by DemoV2 before calling
`paintCanvas`. It has no refs, no React state — only the values needed to
paint a frame.

```typescript
export interface RenderState {
  // Prose
  prepared: PreparedTextWithSegments | null;
  reflowMeta: ReflowMetadata;
  // Frames
  frames: Frame[];
  selectedId: string | null;
  // Cursor / blink
  proseCursor: CursorPos | null;
  blinkOn: boolean;
  textEdit: { frameId: string; col: number } | null;
  // Drawing tool preview
  drawPreview: { startX: number; startY: number; curX: number; curY: number } | null;
  textPlacement: { x: number; y: number; chars: string } | null;
  activeTool: ToolName;
  // Viewport
  canvasW: number;
  canvasH: number;
  scrollTop: number;
  charWidth: number;
  charHeight: number;
}
```

All sub-functions that `paint()` currently uses inline become private helpers
in this file: `findFrameById`, `paintProseCursor`, `paintTextFrameCursor`,
`paintDrawPreview`, `paintTextPlacement`.

#### TDD steps

1. Write `src/canvasRenderer.test.ts` first.

   Test cases (all headless — mock `CanvasRenderingContext2D` via the shared
   mock in `src/test-utils.ts` created in Phase 7; for now, copy the existing
   mock from `harness.test.ts`):

   - `paintCanvas with no state renders only background fill`
     Assert: `fillRect` called once with BG color covering full canvas.

   - `paintCanvas with a rect frame calls renderFrame`
     Pass a single Frame, assert `fillText` is called (cells have characters).

   - `paintCanvas with selectedId renders selection handles`
     Assert `strokeRect` is called once (selection outline).

   - `paintCanvas with proseCursor and blinkOn=true renders cursor rect`
     Assert `fillRect` is called for cursor (narrow rect, white).

   - `paintCanvas with blinkOn=false renders no cursor rect`
     Assert no narrow white `fillRect` call.

   - `paintCanvas with drawPreview tool=rect renders dashed strokeRect`
     Assert `strokeRect` called with correct coordinates and `setLineDash`
     called with `[4, 4]`.

   - `paintCanvas with drawPreview tool=line renders dashed line path`
     Assert `beginPath` + `moveTo` + `lineTo` + `stroke` called.

   - `paintCanvas with textPlacement renders dashed border at snapped position`
     Assert `strokeRect` called at `tp.x, tp.y`.

2. Implement `src/canvasRenderer.ts` to pass each test in sequence.

3. Wire up DemoV2 to use `paintCanvas` (keeping all refs for now — pure
   extraction, no behavior change). Run `npm test` — all 376 tests pass.

**Size limit:** canvasRenderer.ts ≤ 120 lines.

---

### Step 5.2 — src/editorDispatch.ts

Single entry point for all state mutations. Routes to CM state
(`editorState.ts`) or zustand (`frameStore.ts`) depending on action type.
Owns the `findFrameById` / `replaceFrame` logic that currently lives in
DemoV2.

**File:** `src/editorDispatch.ts`

#### Action union type

```typescript
export type EditorAction =
  // Prose editing
  | { type: "insertChar"; char: string }
  | { type: "deleteChar" }
  | { type: "moveProseCursor"; row: number; col: number }
  | { type: "moveProseCursorRelative"; direction: "up" | "down" | "left" | "right" }
  | { type: "clearProseCursor" }
  // Frame selection + drag
  | { type: "selectFrame"; id: string }
  | { type: "clearSelection" }
  | { type: "beginDrag"; frameId: string; startX: number; startY: number; resizeHandle?: ResizeHandle }
  | { type: "continueDrag"; px: number; py: number }
  | { type: "commitDrag" }
  // Drawing tools
  | { type: "beginDrawPreview"; startX: number; startY: number }
  | { type: "updateDrawPreview"; curX: number; curY: number }
  | { type: "commitDraw" }
  | { type: "beginTextPlacement"; x: number; y: number }
  | { type: "updateTextPlacement"; char: string }
  | { type: "commitTextPlacement" }
  | { type: "cancelTextPlacement" }
  // Frame editing
  | { type: "beginTextEdit"; frameId: string; col: number }
  | { type: "insertCharInFrame"; char: string }
  | { type: "deleteCharInFrame" }
  | { type: "moveTextEditCursor"; direction: "left" | "right" }
  | { type: "commitTextEdit" }
  | { type: "deleteSelectedFrame" }
  // Tool selection
  | { type: "setTool"; tool: ToolName }
  // Undo / redo
  | { type: "undo" }
  | { type: "redo" }
  // Document lifecycle
  | { type: "loadDocument"; text: string }
  | { type: "setViewport"; w: number; h: number }
  | { type: "setScroll"; scrollTop: number }
```

#### dispatch signature

```typescript
export function dispatch(action: EditorAction): void
```

`dispatch` reads from stores via zustand's `getState()` and CM's current
state, applies the action, and writes back to stores. It does not return
anything — React components re-render because they are subscribed to stores
(zustand) or to a React state atom that mirrors CM state.

#### Drag state: local to editorDispatch

The current drag state (`DragState` in DemoV2) moves into `editorDispatch.ts`
as module-level mutable state (not exported). It is only meaningful during an
active pointer interaction and does not need to be in React state or the
zustand store.

```typescript
// Private to this module
let _dragState: DragState | null = null;
let _drawPreview: DrawPreview | null = null;
let _textPlacement: TextPlacement | null = null;
```

`canvasRenderer.ts` needs to read these to paint previews. Expose them via
read-only getters:

```typescript
export function getDragPreview(): DrawPreview | null { return _drawPreview; }
export function getTextPlacement(): TextPlacement | null { return _textPlacement; }
```

#### TDD steps

Write `src/editorDispatch.test.ts`. All tests are headless (no DOM, no React).

Test group A — prose editing:

- `insertChar appends to prose state and advances CM cursor`
  Setup: `dispatch({ type: "loadDocument", text: "hello" })`.
  Action: `dispatch({ type: "moveProseCursor", row: 0, col: 5 })` then
  `dispatch({ type: "insertChar", char: " " })`.
  Assert: `getProseState().doc.toString()` === `"hello "`.

- `deleteChar removes character before cursor`
  Setup: load `"hello"`, place cursor at col 5.
  Action: `dispatch({ type: "deleteChar" })`.
  Assert: prose === `"hell"`, cursor col === 4.

- `moveProseCursorRelative ArrowLeft wraps to end of previous line`
  Setup: load `"abc\ndef"`, cursor at row 1 col 0.
  Action: `dispatch({ type: "moveProseCursorRelative", direction: "left" })`.
  Assert: cursor row === 0, col === 3.

Test group B — frame drag:

- `continueDrag moves frame by delta`
  Setup: `frameStore` has frame at `x:100, y:100`, select it, begin drag at
  `startX:100, startY:100`.
  Action: `dispatch({ type: "continueDrag", px: 120, py: 130 })`.
  Assert: `frameStore.getState().frames[0].x === 120`,
  `frameStore.getState().frames[0].y === 130`.

- `continueDrag with resizeHandle=br adjusts width and height`
  Setup: frame 100x50, begin drag from br corner.
  Action: move 20px right, 10px down.
  Assert: frame w === 120, h === 60.

- `commitDrag clears drag state`
  After `commitDrag`, `getDragPreview()` returns null.

Test group C — drawing tools:

- `commitDraw with tool=rect creates a new rect frame in store`
  Setup: `setTool("rect")`, `beginDrawPreview(10, 10)`, `updateDrawPreview(50, 40)`.
  Action: `commitDraw`.
  Assert: `frameStore.getState().frames` has length 1; frame has
  `content.type === "rect"`.

- `commitDraw with tool=line creates a line frame`
  Same pattern, assert `content.type === "line"`.

- `commitDraw rect smaller than one cell does not create frame`
  `updateDrawPreview(11, 11)` (only 1px delta). Assert frames still empty.

Test group D — text placement:

- `updateTextPlacement appends chars`
- `Backspace in updateTextPlacement removes last codepoint`
- `commitTextPlacement creates a text frame`

Test group E — frame text editing:

- `insertCharInFrame inserts char at col and advances col`
- `deleteCharInFrame removes char before col`
- `commitTextEdit clears textEdit state`

Test group F — undo / redo:

- `undo after insertChar restores original prose`
  (Relies on CM history extension from Phase 3.)
- `undo after moveFrame restores original position`
  (Relies on zundo middleware from Phase 4.)
- `redo after undo reapplies action`

Implement dispatch action by action in `src/editorDispatch.ts`, running tests
after each group.

**Size limit:** editorDispatch.ts ≤ 200 lines. If it exceeds that, split
drag/resize math into `src/dragMath.ts` (pure functions, no store access).

---

### Step 5.3 — Rewrite DemoV2.tsx

DemoV2 becomes a thin shell. All business logic is gone. The component:

1. Calls `measureCellSize()` once on mount (via `useEffect`), then calls
   `dispatch({ type: "setViewport", w, h })`.
2. Subscribes to zustand `frameStore` for `frames`, `selectedId`, `activeTool`.
3. Holds a single `proseState` atom in React state that mirrors CM state
   (updated by subscribing to a CM state update callback or by mirroring CM
   state into `useState` on every dispatch).
4. Calls `paintCanvas(ctx, buildRenderState())` in a `useEffect` that runs
   when any subscribed state changes.
5. Translates raw DOM events → `EditorAction` and calls `dispatch`.

**Interaction migration order** — migrate one interaction at a time. After each
step, visually verify in the browser and run `npm test`.

#### 5.3.1 — Prose edit path first

- Replace `proseRef`, `preparedRef`, `metaRef`, `proseCursorRef` with reads
  from CM state / zustand.
- Replace prose keyboard handler with dispatch calls.
- Test: type a character in prose area. It appears. Backspace removes it.

#### 5.3.2 — Frame drag

- Replace `framesRef`, `selectedRef`, `dragRef` with reads from `frameStore`.
- Replace `onMouseDown` / `onMouseMove` / `onMouseUp` with dispatch calls.
- Test: click a frame, drag it. It moves.

#### 5.3.3 — Draw tools (rect, line, text placement)

- Replace `drawPreviewRef`, `textPlacementRef`, `activeToolRef` with dispatch +
  zustand reads.
- Test: draw a rect. It appears. Draw a line. Switch tools with keyboard.

#### 5.3.4 — Text frame editing

- Replace `textEditRef` with dispatch + zustand reads.
- Test: double-click a text frame. Type. Backspace.

#### 5.3.5 — File open / save

- Replace `fileHandleRef`, `autosaveTimerRef` with module-level state in a new
  `src/fileOps.ts` (25 lines max — `openFile`, `saveFile`, `scheduleAutosave`).
- Test: Cmd+O opens picker, Cmd+S saves.

After all 5.3.x steps complete, delete all remaining refs except `canvasRef`.

#### Target shape of DemoV2.tsx after rewrite

```tsx
export default function DemoV2() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const frames = useFrameStore(s => s.frames);
  const selectedId = useFrameStore(s => s.selectedId);
  const activeTool = useFrameStore(s => s.activeTool);
  const [proseState, setProseState] = useProseStateAtom();  // thin wrapper around CM

  // One effect: measure fonts → mark ready
  useEffect(() => { ... }, []);

  // One effect: paint whenever state changes
  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx || !ready) return;
    paintCanvas(ctx, buildRenderState(...));
  }, [ready, frames, selectedId, activeTool, proseState]);

  // One effect: blink timer
  useEffect(() => { ... }, []);

  // One effect: resize listener
  useEffect(() => { ... }, []);

  // Event handlers — one-liners that call dispatch
  const onMouseDown = useCallback((e) => dispatch(mouseDownToAction(e, canvasRef)), []);
  const onMouseMove = useCallback((e) => dispatch(mouseMoveToAction(e, canvasRef)), []);
  const onMouseUp = useCallback(() => dispatch({ type: "commitDrag" }), []);

  if (!ready) return <LoadingScreen />;

  return (
    <div ...>
      <ToolBar />
      <canvas ref={canvasRef} onMouseDown={onMouseDown} onMouseMove={onMouseMove} onMouseUp={onMouseUp} />
      <ScrollSpacer />
    </div>
  );
}
```

`mouseDownToAction` and `mouseMoveToAction` are pure functions in
`src/inputMapper.ts` that translate `MouseEvent` + canvas rect + scroll
position into an `EditorAction`. They have no side effects and are fully
testable without DOM.

**Size limit:** DemoV2.tsx ≤ 150 lines.

#### New helper files created in this step

| File | Lines | Purpose |
|------|-------|---------|
| `src/canvasRenderer.ts` | ≤120 | Pure `paintCanvas()` |
| `src/editorDispatch.ts` | ≤200 | Action dispatch, drag state |
| `src/inputMapper.ts` | ≤60 | Raw events → EditorAction |
| `src/fileOps.ts` | ≤30 | File open / save / autosave |

---

### Step 5.4 — editorDispatch.test.ts migration tests

After the rewrite is complete, add integration-style tests in
`src/editorDispatch.test.ts` that simulate full user interactions end-to-end
through dispatch:

- `load document → click frame → drag → release → prose unchanged`
- `load document → place prose cursor → type "hello" → undo → prose restored`
- `load document → draw rect → delete selected frame → frames empty`

These tests use no React, no DOM. They call `dispatch` directly and read store
state to assert outcomes.

---

## Phase 6 — Z-order + background fill

**Branch:** can land on `feature/demo-rewrite` or its own `feature/z-order` branch.

### Step 6.1 — Add z field to Frame

**File:** `src/frame.ts`

1. Add `z: number` to the `Frame` interface. Default: `0`.

2. Update all `Frame` constructors (`createFrame`, `createRectFrame`,
   `createTextFrame`, `createLineFrame`, `framesFromRegions`) to include
   `z: 0`.

3. Update `framesToMarkdown` and any serialization that outputs frame fields to
   either emit `z` or silently omit when `z === 0` (maintain backward
   compatibility — files without `z` field parse as `z: 0`).

**TDD steps:**

- Existing frame tests still pass (no behavior change — `z` defaults to 0).
- New test: `createRectFrame returns frame with z === 0`.
- New test: `framesFromRegions assigns z === 0 to all frames`.

### Step 6.2 — Sort by z in renderer

**File:** `src/canvasRenderer.ts`

In `paintCanvas`, sort frames by `z` ascending before painting:

```typescript
const sorted = [...frames].sort((a, b) => a.z - b.z);
for (const frame of sorted) { ... }
```

Hit test must use reverse-z sort (topmost first). Since hit testing lives in
`frame.ts` (`hitTestFrames`), update it to iterate in descending z order:

```typescript
export function hitTestFrames(frames: Frame[], px: number, py: number): Frame | null {
  const sorted = [...frames].sort((a, b) => b.z - a.z); // highest z first
  for (const frame of sorted) { ... }
}
```

**TDD steps:**

- `canvasRenderer: frames painted in ascending z order`
  Setup: two frames with z=1 and z=0 overlapping. Assert the z=1 frame's
  `renderFrame` call happens after z=0.
  Implementation: spy on `renderFrame` call order via call-count check or by
  verifying `fillText` is called with z=1 frame's character after z=0.

- `hitTestFrames: returns topmost (highest z) frame when two frames overlap`
  Setup: frame A at `x:0,y:0,w:100,h:100,z:0`, frame B at
  `x:10,y:10,w:50,h:50,z:1`.
  Click at `(30, 30)` (inside both).
  Assert: returns frame B (z=1).

### Step 6.3 — Background fill per frame

**File:** `src/frameRenderer.ts`

Add an optional `bgColor` field to `FrameContent` (or directly to `Frame`):

```typescript
export interface Frame {
  ...
  bgColor?: string; // e.g. "#1e1e2e" or undefined = transparent
}
```

In `renderFrame`, before drawing content, if `frame.bgColor` is set:

```typescript
if (frame.bgColor) {
  ctx.fillStyle = frame.bgColor;
  ctx.fillRect(x, y, frame.w, frame.h);
}
```

Background is not set automatically — it is opt-in. The draw tools in
`editorDispatch.ts` set `bgColor` to the document background color (`BG =
"#1e1e2e"`) when creating new rect frames via the "rect" draw tool. Frames
loaded from scan (`framesFromRegions`) do not get a background (they inherit
the document background, which is correct for scanned documents).

**TDD steps:**

- `renderFrame with bgColor fills rect before drawing content`
  Assert: `fillRect` is called with bgColor before `fillText`.

- `renderFrame without bgColor skips background fillRect`
  Assert: `fillRect` not called (only `fillText` for content).

- `createRectFrame via dispatch setTool=rect has bgColor set to BG`
  In `editorDispatch.test.ts`: after `commitDraw` with rect tool, assert
  `frames[0].bgColor === "#1e1e2e"`.

### Step 6.4 — bringToFront / sendToBack actions

**File:** `src/frameStore.ts` (extends Phase 4 store)

Add actions to the zustand store:

```typescript
bringToFront: (id: string) => void
sendToBack: (id: string) => void
```

`bringToFront` sets `frame.z = max(existing z values) + 1`.
`sendToBack` sets `frame.z = min(existing z values) - 1`.

**File:** `src/editorDispatch.ts`

Add action types:

```typescript
| { type: "bringToFront" }   // acts on selectedId
| { type: "sendToBack" }     // acts on selectedId
```

Keyboard shortcut: `]` → `bringToFront`, `[` → `sendToBack` (when a frame is
selected). Wire in DemoV2 keyboard handler → dispatch.

**TDD steps:**

- `bringToFront increments z above all other frames`
- `sendToBack decrements z below all other frames`
- `bringToFront with no frames is a no-op`
- `z-order keyboard shortcut ] calls bringToFront dispatch action`
  (Use `inputMapper.test.ts`.)

---

## Phase 7 — Cleanup

### Step 7.1 — Extract shared canvas mock to src/test-utils.ts

Currently the `CanvasRenderingContext2D` mock is copy-pasted into multiple test
files. Identify which files duplicate it:

```
grep -rl "getContext\|fillRect\|strokeRect" src/*.test.ts
```

Create `src/test-utils.ts`:

```typescript
export function makeMockCtx(): jest.Mocked<CanvasRenderingContext2D> { ... }
export function makeMockCanvas(): HTMLCanvasElement { ... }
```

Replace all inline mock definitions with `import { makeMockCtx } from
"./test-utils"`.

**TDD steps:**

- Run `npm test` before and after. Test count identical, no failures.

### Step 7.2 — Delete src/_crash.test.ts

This file is a temporary diagnostic. Delete it.

```
git rm src/_crash.test.ts
```

Run `npm test` — count decreases by the number of tests in that file (expected).

### Step 7.3 — Final line count audit

Run:

```bash
wc -l src/*.ts src/*.tsx | sort -rn | head -20
```

Targets:

| File | Target |
|------|--------|
| `src/DemoV2.tsx` | ≤ 150 |
| `src/canvasRenderer.ts` | ≤ 120 |
| `src/editorDispatch.ts` | ≤ 200 |
| `src/inputMapper.ts` | ≤ 60 |
| `src/fileOps.ts` | ≤ 30 |
| `src/frame.ts` | ≤ 310 (adds z + bgColor) |
| `src/frameRenderer.ts` | ≤ 120 (adds bg fill) |
| Total source | < 2,000 |

If any file exceeds its target, do not ship. Refactor until it fits.

### Step 7.4 — Final test run

```bash
npm test
npx playwright test
```

All tests must pass. No skipped tests. Target: 400+ tests (376 existing + new
tests from this plan).

---

## Risk register

| Risk | Mitigation |
|------|-----------|
| Zustand store not yet wired to React re-renders causing stale paints | Use `useFrameStore` selector hook — zustand triggers re-render on selected slice changes |
| CM state updates from dispatch not reflected in `proseState` atom | Dispatch writes to a module-level CM state var AND calls a registered `onUpdate` callback that triggers `setProseState` |
| Drag state living in `editorDispatch` module causes double-render on move | Paint is triggered by requestAnimationFrame in canvas useEffect, not by drag state itself — drag state is not React state |
| `findFrameById` in dispatch needs to handle nested children | Keep existing recursive impl, move it verbatim to `editorDispatch.ts` or `src/frameUtils.ts` |
| bgColor on scanned frames corrupts existing documents | `framesFromRegions` explicitly does not set bgColor — only draw tool dispatch sets it |

---

## Execution order

```
Phase 5.1: canvasRenderer.ts (tests → impl → wire into DemoV2, keep refs)
Phase 5.2: editorDispatch.ts (tests → impl, no UI changes yet)
Phase 5.3.1: Migrate prose editing in DemoV2
Phase 5.3.2: Migrate frame drag in DemoV2
Phase 5.3.3: Migrate draw tools in DemoV2
Phase 5.3.4: Migrate text frame editing in DemoV2
Phase 5.3.5: Migrate file ops in DemoV2
Phase 5.4: Integration tests in editorDispatch.test.ts
Phase 6.1: Add z to Frame
Phase 6.2: Sort by z in renderer + hit test
Phase 6.3: bgColor per frame
Phase 6.4: bringToFront / sendToBack
Phase 7.1: Extract canvas mock to test-utils.ts
Phase 7.2: Delete _crash.test.ts
Phase 7.3: Line count audit
Phase 7.4: Full test run
```

Each step is independently committable. Steps 5.3.1–5.3.5 are the only steps
that carry risk of breaking the live editor — do them one at a time and verify
in the browser after each.
