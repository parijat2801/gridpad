# Virtual Scroll Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make Gridpad handle 2000+ line markdown files without crashing. Canvas stays viewport-sized; only visible lines are materialized and drawn.

**Architecture:** Replace the "materialize all lines upfront" approach with Pretext's streaming layout API. `reflowLayout` becomes a lightweight metadata pass (total height + line ranges). `paint()` streams visible lines on demand using `layoutNextLineRange` + `materializeLineRange`. Canvas is always viewport-sized, never document-sized.

**Tech Stack:** TypeScript, @chenglou/pretext (layoutNextLineRange, materializeLineRange, layout), Vitest

---

### Task 1: New reflowLayout returns metadata, not lines

**Files:**
- Modify: `src/reflowLayout.ts`
- Modify: `src/reflowLayout.test.ts`

**Step 1: Write the failing test**

Add a new test in `src/reflowLayout.test.ts`:

```typescript
  it("reflowMetadata returns totalHeight and lineCount without materializing text", () => {
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const meta = reflowMetadata(prepared, CANVAS_WIDTH, LINE_HEIGHT, []);
    expect(meta.totalHeight).toBeGreaterThan(0);
    expect(meta.lineCount).toBeGreaterThan(0);
  });
```

**Step 2: Run test to verify it fails**

Run: `npx vitest run src/reflowLayout.test.ts`
Expected: FAIL — `reflowMetadata` not exported

**Step 3: Write minimal implementation**

In `src/reflowLayout.ts`, add a new function that uses `layoutNextLineRange` (no text materialization) to compute total height and line count:

```typescript
import {
  layoutNextLine,
  layoutNextLineRange,
  materializeLineRange,
  type PreparedTextWithSegments,
  type LayoutCursor,
  type LayoutLineRange,
} from "@chenglou/pretext";

export interface ReflowMetadata {
  totalHeight: number;
  lineCount: number;
  /** Obstacle list — stored for paint-time reflow */
  obstacles: Obstacle[];
}

export function reflowMetadata(
  prepared: PreparedTextWithSegments,
  canvasWidth: number,
  lineHeight: number,
  obstacles: Obstacle[],
): ReflowMetadata {
  let cursor: LayoutCursor = { segmentIndex: 0, graphemeIndex: 0 };
  let lineTop = 0;
  let lineCount = 0;
  let exhausted = false;

  while (!exhausted) {
    const bandTop = lineTop;
    const bandBottom = lineTop + lineHeight;

    const blocked: Interval[] = [];
    for (const obs of obstacles) {
      if (bandBottom <= obs.y || bandTop >= obs.y + obs.h) continue;
      blocked.push({ left: obs.x, right: obs.x + obs.w });
    }

    const slots = carveSlots({ left: 0, right: canvasWidth }, blocked);

    if (slots.length === 0) {
      lineTop += lineHeight;
      if (lineTop > 50000) break;
      continue;
    }

    slots.sort((a, b) => a.left - b.left);

    for (const slot of slots) {
      const range = layoutNextLineRange(prepared, cursor, slot.right - slot.left);
      if (range === null) { exhausted = true; break; }
      lineCount++;
      cursor = range.end;
    }

    lineTop += lineHeight;
  }

  return { totalHeight: lineTop, lineCount, obstacles };
}
```

Keep the existing `reflowLayout` function — it's still used by tests. Mark it with a comment `/** @deprecated Use reflowMetadata + paintVisibleLines */`.

**Step 4: Run test to verify it passes**

Run: `npx vitest run src/reflowLayout.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add src/reflowLayout.ts src/reflowLayout.test.ts
git commit -m "feat: reflowMetadata computes height without materializing text"
```

---

### Task 2: paintVisibleLines streams only visible content

**Files:**
- Modify: `src/reflowLayout.ts`
- Modify: `src/reflowLayout.test.ts`

**Step 1: Write the failing test**

Add in `src/reflowLayout.test.ts`:

```typescript
  it("paintVisibleLines returns only lines in viewport", () => {
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    // Get all lines for comparison
    const all = reflowLayout(prepared, CANVAS_WIDTH, LINE_HEIGHT, []);
    // Get only lines visible in viewport y=0..40 (first 2 line bands)
    const visible = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [], 0, 40);
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThanOrEqual(all.lines.length);
    // All returned lines should have y < 40
    for (const line of visible) {
      expect(line.y).toBeLessThan(40);
    }
  });

  it("paintVisibleLines with scroll offset skips top lines", () => {
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const all = reflowLayout(prepared, CANVAS_WIDTH, LINE_HEIGHT, []);
    if (all.lines.length < 3) return; // need enough lines
    // Viewport starting at y=40, height=40
    const visible = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [], 40, 40);
    expect(visible.length).toBeGreaterThan(0);
    // None should be from the first line band (y=0)
    for (const line of visible) {
      expect(line.y).toBeGreaterThanOrEqual(20); // at least second band
    }
  });

  it("paintVisibleLines with obstacles flows around them", () => {
    const obstacle: Obstacle = { x: 100, y: 20, w: 200, h: 40 };
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const visible = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [obstacle], 0, 100);
    expect(visible.length).toBeGreaterThan(0);
    // Some lines in the obstacle band should have x > 0 or narrowed width
    const affected = visible.filter(l => {
      const top = l.y, bot = l.y + LINE_HEIGHT;
      return bot > obstacle.y && top < obstacle.y + obstacle.h;
    });
    if (affected.length > 0) {
      expect(affected.some(l => l.x > 0 || l.width < CANVAS_WIDTH - 1)).toBe(true);
    }
  });
```

**Step 2: Run test to verify it fails**

Run: `npx vitest run src/reflowLayout.test.ts`
Expected: FAIL — `paintVisibleLines` not exported

**Step 3: Write minimal implementation**

In `src/reflowLayout.ts`, add:

```typescript
/**
 * Stream-layout only the lines visible in [scrollTop, scrollTop+viewportHeight].
 * Uses layoutNextLineRange to skip lines above the viewport (cheap — no text
 * materialization). Calls materializeLineRange only for visible lines.
 */
export function paintVisibleLines(
  prepared: PreparedTextWithSegments,
  canvasWidth: number,
  lineHeight: number,
  obstacles: Obstacle[],
  scrollTop: number,
  viewportHeight: number,
): PositionedLine[] {
  const viewTop = scrollTop - lineHeight; // 1 line pad above
  const viewBot = scrollTop + viewportHeight + lineHeight; // 1 line pad below
  const result: PositionedLine[] = [];
  let cursor: LayoutCursor = { segmentIndex: 0, graphemeIndex: 0 };
  let lineTop = 0;
  let exhausted = false;

  while (!exhausted) {
    const bandTop = lineTop;
    const bandBottom = lineTop + lineHeight;

    // Past bottom of viewport — stop
    if (bandTop > viewBot) break;

    const blocked: Interval[] = [];
    for (const obs of obstacles) {
      if (bandBottom <= obs.y || bandTop >= obs.y + obs.h) continue;
      blocked.push({ left: obs.x, right: obs.x + obs.w });
    }

    const slots = carveSlots({ left: 0, right: canvasWidth }, blocked);

    if (slots.length === 0) {
      lineTop += lineHeight;
      if (lineTop > 50000) break;
      continue;
    }

    slots.sort((a, b) => a.left - b.left);

    const inViewport = bandBottom > viewTop && bandTop < viewBot;

    for (const slot of slots) {
      if (inViewport) {
        // Visible — materialize text
        const line = layoutNextLine(prepared, cursor, slot.right - slot.left);
        if (line === null) { exhausted = true; break; }
        result.push({
          x: Math.round(slot.left),
          y: Math.round(lineTop),
          text: line.text,
          width: line.width,
          startCursor: { segmentIndex: line.start.segmentIndex, graphemeIndex: line.start.graphemeIndex },
        });
        cursor = line.end;
      } else {
        // Above viewport — skip cheaply (no text materialization)
        const range = layoutNextLineRange(prepared, cursor, slot.right - slot.left);
        if (range === null) { exhausted = true; break; }
        cursor = range.end;
      }
    }

    lineTop += lineHeight;
  }

  return result;
}
```

**Step 4: Run test to verify it passes**

Run: `npx vitest run src/reflowLayout.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add src/reflowLayout.ts src/reflowLayout.test.ts
git commit -m "feat: paintVisibleLines streams only viewport content"
```

---

### Task 3: Wire DemoV2 to virtual scroll

**Files:**
- Modify: `src/DemoV2.tsx`

**Step 1: Write the failing test**

No new test file — this is a wiring change. We verify via the full test suite + manual testing that the app works.

Add a journey test in `src/journey.test.ts`:

```typescript
  it("large pure-prose file opens without OOM", () => {
    const bigDoc = "# Big File\n\n" + "Lorem ipsum dolor sit amet. ".repeat(500);
    expect(() => simulateOpen(bigDoc)).not.toThrow();
    const { frames, proseText } = simulateOpen(bigDoc);
    expect(frames.length).toBe(0);
    expect(proseText.length).toBeGreaterThan(1000);
  });
```

**Step 2: Run test to verify it passes (should already pass since simulateOpen doesn't touch canvas)**

Run: `npx vitest run src/journey.test.ts`

**Step 3: Wire DemoV2**

Replace `linesRef` usage with the new virtual scroll approach:

1. Replace `linesRef` with `metaRef` (stores `ReflowMetadata`):
```typescript
const metaRef = useRef<ReflowMetadata>({ totalHeight: 0, lineCount: 0, obstacles: [] });
```

2. Update `doLayout` to use `reflowMetadata`:
```typescript
function doLayout() {
  if (!preparedRef.current) { metaRef.current = { totalHeight: 0, lineCount: 0, obstacles: [] }; return; }
  metaRef.current = reflowMetadata(preparedRef.current, sizeRef.current.w, LH, framesToObstacles(framesRef.current));
}
```

3. Update `contentHeight()`:
```typescript
function contentHeight(): number {
  let h = metaRef.current.totalHeight;
  for (const f of framesRef.current) h = Math.max(h, f.y + f.h);
  return Math.max(h + 40, 100);
}
```

4. Update `paint()` — canvas is viewport-sized, uses `paintVisibleLines`:
```typescript
function paint() {
  const canvas = canvasRef.current;
  if (!canvas) return;
  const { w, h: viewH } = sizeRef.current;
  const scrollTop = canvas.parentElement?.scrollTop ?? 0;
  const dpr = window.devicePixelRatio || 1;

  // Canvas is VIEWPORT-sized — fixed regardless of document length
  const pw = Math.floor(w * dpr), ph = Math.floor(viewH * dpr);
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }

  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.translate(0, -scrollTop);

  ctx.fillStyle = BG;
  ctx.fillRect(0, scrollTop, w, viewH);
  ctx.font = FONT; ctx.fillStyle = FG_COLOR; ctx.textBaseline = "top";

  // Stream only visible lines
  if (preparedRef.current) {
    const visible = paintVisibleLines(
      preparedRef.current, w, LH,
      metaRef.current.obstacles, scrollTop, viewH,
    );
    for (const line of visible) ctx.fillText(line.text, line.x, line.y);
  }

  // Frames (with viewport culling)
  const viewTop = scrollTop - LH, viewBot = scrollTop + viewH + LH;
  const cw = cwRef.current, ch = chRef.current;
  for (const frame of framesRef.current) {
    if (frame.y + frame.h >= viewTop && frame.y <= viewBot) renderFrame(ctx, frame, 0, 0, cw, ch);
  }
  // ... selection, cursors, previews unchanged (already use absolute coords)
}
```

5. Update `proseCursorFromClick` — it currently reads `linesRef.current`. Replace with a call to `paintVisibleLines` to get the lines near the click:
```typescript
function proseCursorFromClick(px: number, py: number): CursorPos | null {
  if (!preparedRef.current) return null;
  const scrollTop = canvasRef.current?.parentElement?.scrollTop ?? 0;
  const visible = paintVisibleLines(
    preparedRef.current, sizeRef.current.w, LH,
    metaRef.current.obstacles, scrollTop, sizeRef.current.h,
  );
  if (visible.length === 0) return null;
  const charWidth = getCharWidth();
  let bestIdx = 0, bestDist = Infinity;
  for (let i = 0; i < visible.length; i++) {
    const dist = Math.abs(visible[i].y + LH / 2 - py);
    if (dist < bestDist) { bestDist = dist; bestIdx = i; }
  }
  const best = visible[bestIdx];
  const row = best.startCursor.segmentIndex;
  const clickCol = Math.max(0, Math.floor((px - best.x) / charWidth));
  const col = best.startCursor.graphemeIndex + Math.min(clickCol, best.text.length);
  const srcLines = proseRef.current.split("\n");
  return { row: Math.min(row, srcLines.length - 1), col: Math.min(col, (srcLines[Math.min(row, srcLines.length - 1)] ?? "").length) };
}
```

6. Update the spacer div in JSX — needs a div to provide scroll height:
```jsx
<div style={{ position: "fixed", inset: 0, overflow: "auto", background: "#141420" }} onScroll={paint}>
  <div style={{ height: contentHeight(), pointerEvents: "none" }} /> {/* scroll spacer */}
  <canvas
    ref={canvasRef}
    tabIndex={0}
    style={{ display: "block", width: sizeRef.current.w, position: "sticky", top: 0, outline: "none", cursor: "default" }}
    onMouseDown={onMouseDown}
    onMouseMove={onMouseMove}
    onMouseUp={onMouseUp}
  />
</div>
```

The key: canvas is `position: sticky; top: 0` — stays in viewport while outer div scrolls. The spacer div provides the total document height for the scrollbar.

**Step 4: Run full test suite**

Run: `npx vitest run`
Expected: All tests pass

**Step 5: Manual test**

Open http://localhost:5174, load the 1935-line evaluation pipeline file. Should:
- Open instantly (no OOM)
- Scroll smoothly (only visible lines rendered)
- Click to place cursor works

**Step 6: Commit**

```bash
git add src/DemoV2.tsx src/journey.test.ts
git commit -m "feat: virtual scroll — viewport-sized canvas, stream visible lines only"
```

---

### Task 4: Clean up deprecated reflowLayout

**Files:**
- Modify: `src/reflowLayout.ts`
- Modify: `src/reflowLayout.test.ts`

**Step 1: Update existing reflowLayout tests to use paintVisibleLines**

Replace the tests that use `reflowLayout` with equivalent tests using `paintVisibleLines(prepared, width, lineHeight, obstacles, 0, 99999)` (full viewport = all lines).

**Step 2: Remove the old `reflowLayout` function**

Delete the function body. Update the `ReflowResult` type if still needed, or remove it.

**Step 3: Update any remaining imports**

Search for `reflowLayout` in all files and update.

**Step 4: Run full suite**

Run: `npx vitest run`
Expected: All tests pass

**Step 5: Commit**

```bash
git add src/reflowLayout.ts src/reflowLayout.test.ts
git commit -m "cleanup: remove deprecated reflowLayout, tests use paintVisibleLines"
```
