# Phase 4 Execution: DemoV2 Extraction — Thin Shell Target

**Depends on:** Phases 1-3 complete.
**Verification command:** `cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run`

**Note:** Phase 4 is a pure refactor — zero behavior changes. All tests must pass before and after each extraction. The DemoV2.tsx line numbers referenced here assume Phases 1-3 changes are applied.

---

## Task 1: Extract `proseCursorFromClick` to `cursorFind.ts`

This is the simplest extraction — a pure function with a clear boundary.

### Test (RED) — create `src/cursorFind.test.ts`

```typescript
import { describe, it, expect } from "vitest";
import { proseCursorFromClick } from "./cursorFind";
import type { PositionedLine } from "./reflowLayout";

const LINE_HEIGHT = 20;

function makeLine(text: string, x: number, y: number, sourceLine: number, sourceCol = 0): PositionedLine {
  return { text, x, y, width: text.length * 8, sourceLine, sourceCol };
}

describe("proseCursorFromClick", () => {
  it("returns null when no lines exist", () => {
    const result = proseCursorFromClick(100, 100, [], LINE_HEIGHT, () => 0, 10);
    expect(result).toBeNull();
  });

  it("snaps to closest line vertically", () => {
    const lines = [
      makeLine("hello", 0, 0, 0),
      makeLine("world", 0, 20, 1),
    ];
    // Click near line 2 (y=25, closer to line at y=20)
    const result = proseCursorFromClick(0, 25, lines, LINE_HEIGHT, (s) => s.length * 8, 10);
    expect(result).not.toBeNull();
    expect(result!.row).toBe(1);
  });

  it("returns col 0 when clicking before line start", () => {
    const lines = [makeLine("hello", 50, 0, 0)];
    const result = proseCursorFromClick(10, 5, lines, LINE_HEIGHT, (s) => s.length * 8, 10);
    expect(result).not.toBeNull();
    expect(result!.col).toBe(0);
  });

  it("returns end-of-line col when clicking past line end", () => {
    const lines = [makeLine("hi", 0, 0, 0)];
    // measureWidth returns 8 per char, "hi" = 16px. Click at x=100 (way past)
    const result = proseCursorFromClick(100, 5, lines, LINE_HEIGHT, (s) => s.length * 8, 10);
    expect(result).not.toBeNull();
    expect(result!.col).toBe(2);
  });

  it("clamps row to docLines - 1", () => {
    const lines = [makeLine("hello", 0, 0, 0)];
    // docLines=1, click near line
    const result = proseCursorFromClick(0, 5, lines, LINE_HEIGHT, (s) => s.length * 8, 1);
    expect(result).not.toBeNull();
    expect(result!.row).toBe(0);
  });
});
```

### Implementation (GREEN) — edit `src/cursorFind.ts`

Add this function after `findCursorLine`. The key change from the DemoV2 version: instead of reading `canvasRef.current.getContext("2d")`, it takes a `measureWidth` callback (same pattern as `findCursorLine`). Instead of reading `stateRef.current`, it takes `docLines: number` for clamping.

```typescript
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Convert a canvas click position (px, py) to a prose cursor position.
 * Pure function — no DOM or React dependencies.
 */
export function proseCursorFromClick(
  px: number,
  py: number,
  lines: PositionedLine[],
  lineHeight: number,
  measureWidth: (text: string) => number,
  docLines: number,
): { row: number; col: number } | null {
  if (lines.length === 0) return null;

  // Find closest visual line — vertical distance first, horizontal tie-break
  let best: PositionedLine | null = null;
  let bestDist = Infinity;
  const candidates: PositionedLine[] = [];
  let minVDist = Infinity;

  for (const pl of lines) {
    const vDist = Math.abs(pl.y + lineHeight / 2 - py);
    if (vDist < minVDist) minVDist = vDist;
  }
  for (const pl of lines) {
    const vDist = Math.abs(pl.y + lineHeight / 2 - py);
    if (vDist <= minVDist + 1) candidates.push(pl);
  }
  if (candidates.length === 1) {
    best = candidates[0];
  } else {
    for (const pl of candidates) {
      if (px >= pl.x && px <= pl.x + pl.width) { best = pl; break; }
    }
    if (!best) {
      for (const pl of candidates) {
        const hDist = px < pl.x ? pl.x - px : px > pl.x + pl.width ? px - pl.x - pl.width : 0;
        if (hDist < bestDist) { bestDist = hDist; best = pl; }
      }
    }
  }
  if (!best) return null;

  const row = best.sourceLine;
  const graphemes = [...graphemeSegmenter.segment(best.text)];
  let clickCol = graphemes.length;
  const relX = px - best.x;
  for (let g = 0; g < graphemes.length; g++) {
    const prefix = graphemes.slice(0, g + 1).map(s => s.segment).join("");
    const w = measureWidth(prefix);
    if (w > relX) {
      const prevW = g > 0 ? measureWidth(graphemes.slice(0, g).map(s => s.segment).join("")) : 0;
      clickCol = (relX - prevW) < (w - relX) ? g : g + 1;
      break;
    }
  }
  const col = best.sourceCol + Math.min(clickCol, graphemes.length);

  const clampedRow = Math.min(Math.max(row, 0), docLines - 1);
  return { row: clampedRow, col };
}
```

Then in `src/DemoV2.tsx`, replace the inline `proseCursorFromClick` function with a call to the imported version. Import:
```typescript
import { findCursorLine, proseCursorFromClick } from "./cursorFind";
```

Replace the inline `proseCursorFromClick` function (DemoV2.tsx ~lines 350-416) with a wrapper:
```typescript
  function proseCursorFromClickLocal(px: number, py: number): CursorPos | null {
    const state = stateRef.current;
    if (!state) return null;
    const canvas = canvasRef.current;
    const mw = canvas
      ? (() => { const ctx = canvas.getContext("2d")!; ctx.font = PROSE_FONT_RENDER; return (s: string) => ctx.measureText(s).width; })()
      : (s: string) => s.length * 8;
    const result = proseCursorFromClick(px, py, linesRef.current, PROSE_LINE_HEIGHT, mw, state.doc.lines);
    if (!result) return null;
    // Clamp col against actual line grapheme count
    const lineText = state.doc.line(result.row + 1).text;
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const lineGraphemes = [...segmenter.segment(lineText)].length;
    return { row: result.row, col: Math.min(result.col, lineGraphemes) };
  }
```

Then update all call sites from `proseCursorFromClick(px, py)` to `proseCursorFromClickLocal(px, py)`.

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run src/cursorFind.test.ts src/editorState.test.ts
```

### Commit
```
refactor: extract proseCursorFromClick to cursorFind.ts
```

---

## Task 2: Extract `canvasPaint.ts`

### Implementation — create `src/canvasPaint.ts`

Move the `paint()` function body into a pure `paintCanvas` function. No tests needed — this is a pure extraction with zero logic changes. Verification is all existing tests still pass.

**Interface:**
```typescript
import type { Frame } from "./frame";
import type { PositionedLine } from "./reflowLayout";
import type { EditorState } from "@codemirror/state";

export interface PaintContext {
  canvas: HTMLCanvasElement;
  state: EditorState;
  frames: Frame[];
  lines: PositionedLine[];
  viewW: number;
  viewH: number;
  charWidth: number;
  charHeight: number;
  selectedId: string | null;
  proseCursor: { row: number; col: number } | null;
  textEdit: { frameId: string; col: number } | null;
  blinkOn: boolean;
  drawPreview: { startX: number; startY: number; curX: number; curY: number } | null;
  textPlacement: { x: number; y: number; chars: string } | null;
  activeTool: string;
}

export function paintCanvas(ctx: PaintContext): void {
  // ... moved paint body from DemoV2
}
```

DemoV2's `paint()` becomes:
```typescript
function paint() {
  const canvas = canvasRef.current;
  if (!canvas || !stateRef.current) return;
  paintCanvas({
    canvas, state: stateRef.current, frames: framesRef.current,
    lines: linesRef.current, viewW: sizeRef.current.w, viewH: sizeRef.current.h,
    charWidth: cwRef.current, charHeight: chRef.current,
    selectedId: getSelectedId(stateRef.current),
    proseCursor: proseCursorRef.current, textEdit: textEditRef.current,
    blinkOn: blinkRef.current,
    drawPreview: drawPreviewRef.current, textPlacement: textPlacementRef.current,
    activeTool: activeToolRef.current,
  });
}
```

**Note:** `paintCanvas` needs access to `renderFrame`, `renderFrameSelection`, `findCursorLine`, `findFrameById`, and font constants. Import them directly in `canvasPaint.ts`. The `findFrameById` function should also be extracted — it's a pure tree traversal used by both paint and interaction. Move it to `frame.ts` or a shared utility.

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run
```

### Commit
```
refactor: extract paint logic to canvasPaint.ts
```

---

## Task 3: Extract `canvasInteraction.ts`

### Implementation — create `src/canvasInteraction.ts`

Move `onMouseDown`, `onMouseMove`, `onMouseUp` and their helpers (`computeHandleRects`, `hitTestHandle`, `hasDescendant`, `findFrameById`) into a pure module.

**Interfaces:**
```typescript
export interface CanvasRefs {
  stateRef: { current: EditorState };
  framesRef: { current: Frame[] };
  dragRef: { current: DragState | null };
  cwRef: { current: number };
  chRef: { current: number };
  proseCursorRef: { current: CursorPos | null };
  blinkRef: { current: boolean };
  textEditRef: { current: { frameId: string; col: number } | null };
  lastClickRef: { current: { time: number; px: number; py: number } | null };
  drawPreviewRef: { current: DrawPreview | null };
  textPlacementRef: { current: TextPlacement | null };
  activeToolRef: { current: ToolName };
  linesRef: { current: PositionedLine[] };
  fileHandleRef: { current: FileSystemFileHandle | null };
}

export interface CanvasCallbacks {
  paint(): void;
  doLayout(): void;
  scheduleAutosave(): void;
  setCanvasCursor(c: string): void;
  setTool(t: ToolName): void;
  proseCursorFromClick(px: number, py: number): CursorPos | null;
}

export function createCanvasHandlers(refs: CanvasRefs, callbacks: CanvasCallbacks) {
  return { onMouseDown, onMouseMove, onMouseUp };
}
```

DemoV2 builds the refs and callbacks objects and calls `createCanvasHandlers`.

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run
```

### Commit
```
refactor: extract mouse handlers to canvasInteraction.ts
```

---

## Task 4: Extract `keyboardHandler.ts`

### Implementation — create `src/keyboardHandler.ts`

Move the keyboard handler (~lines 615-880) into a pure module.

**Interfaces:**
```typescript
export interface KeyboardRefs {
  stateRef: { current: EditorState };
  framesRef: { current: Frame[] };
  proseRef: { current: string };
  preparedRef: { current: PreparedCache };
  cwRef: { current: number };
  chRef: { current: number };
  proseCursorRef: { current: CursorPos | null };
  blinkRef: { current: boolean };
  textEditRef: { current: { frameId: string; col: number } | null };
  textPlacementRef: { current: TextPlacement | null };
  activeToolRef: { current: ToolName };
  fileHandleRef: { current: FileSystemFileHandle | null };
  autosaveTimerRef: { current: ReturnType<typeof setTimeout> | null };
}

export interface KeyboardCallbacks {
  paint(): void;
  doLayout(): void;
  scheduleAutosave(): void;
  saveToHandle(h: FileSystemFileHandle): Promise<void>;
  setTool(t: ToolName): void;
  findFrameById(frames: Frame[], id: string): FindResult | null;
}

export function createKeyboardHandler(refs: KeyboardRefs, callbacks: KeyboardCallbacks) {
  return async function handleKeyDown(e: KeyboardEvent): Promise<void> {
    // ... moved keyboard handler body
  };
}
```

DemoV2 builds the refs/callbacks and uses `createKeyboardHandler` in the `useEffect`.

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run
```

### Commit
```
refactor: extract keyboard handler to keyboardHandler.ts
```

---

## Task 5: Final cleanup — verify DemoV2 is thin shell

After all extractions, DemoV2.tsx should be ~200-250 lines containing:
- Ref declarations (~50 lines)
- `loadDocument` + `doLayout` (~20 lines)
- `useEffect` hooks (~25 lines)
- File I/O helpers (~20 lines)
- Tool state + callback/ref construction (~50 lines)
- JSX (~25 lines)

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && wc -l src/DemoV2.tsx  # Should be ~200-250
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run
cd /Users/parijat/dev/gridpad-phase-exec && npm run build
```

### Commit
```
refactor: DemoV2 is now a thin shell (~250 lines)
```

---

## Final Phase 4 verification
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run && npm run build
```
