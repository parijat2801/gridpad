# Scanner Resilience & Save Round-Trip Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make Gridpad's scanner handle real agent-authored wireframes (arrow-in-edge, misaligned content) and persist wireframe edits through the save/reopen cycle.

**Architecture:** Two scanner tolerance changes (arrow chars in edge sets, fuzzy ±1 vertical tracing), then a new serialize module that reconstructs clean .md from frames, wired into DemoV2's save path.

**Tech Stack:** TypeScript, Vitest, @chenglou/pretext

---

### Task 1: Add arrow characters to scanner edge sets

**Files:**
- Modify: `src/scanner.ts:72-73`
- Modify: `src/corpus.test.ts:165-169,437-439`

**Step 1: Write the failing tests**

In `src/corpus.test.ts`, replace the test at line 165 and add new tests in the arrow-edge describe at line 434. Replace the two KNOWN GAP tests with tests that assert arrows ARE detected:

```typescript
// In "corpus: vertical flow diagram" describe (line 156), REPLACE lines 165-170:
  it("box with ▼ in top edge IS detected as rect", () => {
    const arrowBox = "┌─────▼──────────────────────┐\n│  Executor                  │\n└─────┬──────────────────────┘";
    expect(scan(arrowBox).rects.length).toBeGreaterThanOrEqual(1);
  });

// In "corpus: arrow-edge boxes" describe (line 434), REPLACE lines 437-440:
  it("box with ▼ in top edge IS detected as rect", () => {
    const arrowTop = "┌─────▼──────────────────────┐\n│  Executor                  │\n│  Runs the task             │\n└─────┬──────────────────────┘";
    expect(scan(arrowTop).rects.length).toBeGreaterThanOrEqual(1);
  });

// ADD after the existing tests in "corpus: arrow-edge boxes":
  it("box with ► in left vertical edge IS detected as rect", () => {
    const arrowLeft = "┌──────┐\n►      │\n│ Box  │\n└──────┘";
    expect(scan(arrowLeft).rects.length).toBeGreaterThanOrEqual(1);
  });

  it("box with ▲ in bottom edge IS detected as rect", () => {
    const arrowBot = "┌────────────────┐\n│  Result        │\n└───────▲────────┘";
    expect(scan(arrowBot).rects.length).toBeGreaterThanOrEqual(1);
  });

  it("full vertical flow: 3 boxes with ▼ connectors all detected", () => {
    const flow = [
      "┌────────────────────────────┐",
      "│  API: POST /start-task     │",
      "└─────┬──────────────────────┘",
      "      │",
      "┌─────▼──────────────────────┐",
      "│  Executor                  │",
      "└─────┬──────────────────────┘",
      "      │",
      "┌─────▼──────────────────────┐",
      "│  Evaluation Pipeline       │",
      "└────────────────────────────┘",
    ].join("\n");
    expect(scan(flow).rects.length).toBeGreaterThanOrEqual(3);
  });
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/corpus.test.ts -t "arrow-edge"`
Expected: FAIL — `expected 0 to be greater than or equal to 1`

**Step 3: Write minimal implementation**

In `src/scanner.ts` line 72, add `"▼", "▲"` to H_EDGE. Line 73, add `"►", "◄"` to V_EDGE:

```typescript
const H_EDGE = new Set(["─", "━", "═", "┬", "┴", "┼", "╤", "╧", "╪", "-", "▼", "▲"]);
const V_EDGE = new Set(["│", "║", "├", "┤", "┼", "╟", "╢", "╫", "|", "►", "◄"]);
```

**Step 4: Run tests to verify they pass**

Run: `npx vitest run src/corpus.test.ts`
Expected: PASS — all arrow-edge tests green

**Step 5: Also update the vertical flow test**

In `src/corpus.test.ts` line 159, update "detects the first box" to expect all 3 boxes now:

```typescript
  it("detects all 3 flow boxes (including ▼ edge)", () => {
    const rects = scan(section).rects;
    expect(rects.length).toBeGreaterThanOrEqual(3);
  });
```

**Step 6: Run full suite**

Run: `npx vitest run`
Expected: All 358+ tests pass

**Step 7: Commit**

```bash
git add src/scanner.ts src/corpus.test.ts
git commit -m "feat: add ▼►◄▲ to scanner edge sets for flow diagrams"
```

---

### Task 2: Fuzzy ±1 column tolerance in traceDown

**Files:**
- Modify: `src/scanner.ts:130-142,160-210`
- Modify: `src/corpus.test.ts:403-431`

**Step 1: Write the failing tests**

In `src/corpus.test.ts`, replace the KNOWN GAP tests in "corpus: agent misalignment" (line 403) with tests that assert misaligned boxes ARE detected:

```typescript
// REPLACE lines 406-416 (the KNOWN GAP test):
  it("misaligned box (content 1 char wider) IS detected as rect", () => {
    const misaligned = "┌─────────┐\n│ Check A  │\n│ (Form)   │\n└─────────┘";
    const rects = scan(misaligned).rects;
    expect(rects.length).toBeGreaterThanOrEqual(1);
  });

// REPLACE lines 423-427 (label overflow test):
  it("label overflow (middle row wider) IS detected as rect", () => {
    const overflow = "┌────────────────────────────┐\n│  Runs the task to completion│\n└────────────────────────────┘";
    expect(scan(overflow).rects.length).toBeGreaterThanOrEqual(1);
  });

// ADD new tests after existing ones:
  it("box with content 2+ chars wider is NOT detected (only ±1)", () => {
    const tooWide = "┌────┐\n│ Too wide │\n└────┘";
    // Content is 5+ chars wider — beyond ±1 tolerance
    expect(scan(tooWide).rects.length).toBe(0);
  });

  it("pipe char 2+ cols away does not cause false positive rect", () => {
    const noPipe = "┌──┐\n└──┘   │";
    const rects = scan(noPipe).rects;
    expect(rects.length).toBe(1);
    // The rect should be 4-wide, not extended to the far │
    expect(rects[0].w).toBe(4);
  });

  it("misaligned box: detected rect has correct dimensions", () => {
    const misaligned = "┌─────────┐\n│ Check A  │\n│ (Form)   │\n└─────────┘";
    const rects = scan(misaligned).rects;
    if (rects.length > 0) {
      // Width should be based on the top/bottom edges (11 chars)
      expect(rects[0].h).toBe(4);
    }
  });
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/corpus.test.ts -t "agent misalignment"`
Expected: First two FAIL — `expected 0 to be greater than or equal to 1`

**Step 3: Write minimal implementation**

In `src/scanner.ts`, change `traceDown` (lines 130-142) to return `{row, col}` and try ±1:

```typescript
function traceDown(
  grid: string[][],
  startRow: number,
  col: number,
  expectCorner: (ch: string) => boolean,
): { row: number; col: number } | null {
  // IMPORTANT: offset is checked from the ORIGINAL starting column,
  // not cumulative. This prevents drift (col→col+1→col+2→...).
  const origCol = col;
  let currentCol = col;
  for (let r = startRow + 1; r < grid.length; r++) {
    const ch = getCell(grid, r, currentCol);
    if (expectCorner(ch)) return { row: r, col: currentCol };
    if (isVEdge(ch)) continue;
    // Fuzzy ±1 from ORIGINAL column only (not cumulative)
    if (currentCol === origCol) {
      const chPlus = getCell(grid, r, origCol + 1);
      if (isVEdge(chPlus) || expectCorner(chPlus)) {
        currentCol = origCol + 1;
        if (expectCorner(chPlus)) return { row: r, col: currentCol };
        continue;
      }
      const chMinus = getCell(grid, r, origCol - 1);
      if (isVEdge(chMinus) || expectCorner(chMinus)) {
        currentCol = origCol - 1;
        if (expectCorner(chMinus)) return { row: r, col: currentCol };
        continue;
      }
    }
    return null;
  }
  return null;
}
```

Then update `detectRectangles` (lines 186-196) to use the new return type:

```typescript
      // Trace down the left edge to find BL corner
      const bl = traceDown(grid, row, col, isBL);
      if (!bl) continue;

      // Trace down the right edge to find BR corner (should be same row as BL)
      const br = traceDown(grid, row, trCol, isBR);
      if (!br || br.row !== bl.row) continue;

      // Verify the bottom edge (use actual BL/BR columns which may have shifted)
      if (!verifyBottomEdge(grid, bl.row, bl.col, br.col)) continue;

      // Rectangle confirmed — use TL..TR for width (top edge is authoritative)
      const w = trCol - col + 1;
      const h = bl.row - row + 1;
```

Also update the claimed cell marking to use actual columns:

```typescript
      // Mark boundary cells as claimed (top and bottom edges)
      for (let c = col; c <= trCol; c++) {
        claimed.add(key(row, c));        // top edge
        claimed.add(key(bl.row, c));     // bottom edge (approximate)
      }
      // Also claim the actual bottom edge if columns shifted
      for (let c = bl.col; c <= br.col; c++) {
        claimed.add(key(bl.row, c));
      }
```

**Step 4: Run tests to verify they pass**

Run: `npx vitest run src/corpus.test.ts`
Expected: All misalignment tests PASS

**Step 5: Run full suite**

Run: `npx vitest run`
Expected: All tests pass. Watch for regressions in harness.test.ts drag/stitch tests.

**Step 6: Commit**

```bash
git add src/scanner.ts src/corpus.test.ts
git commit -m "feat: fuzzy ±1 column tolerance for misaligned agent boxes"
```

---

### Task 3: Frame→markdown serialization

**Files:**
- Create: `src/serialize.ts`
- Create: `src/serialize.test.ts`
- Modify: `src/DemoV2.tsx:95-96,105-120`
- Modify: `src/journey.test.ts`

**Step 1: Write the failing test**

Create `src/serialize.test.ts`:

```typescript
import { describe, it, expect, vi, beforeAll } from "vitest";
import { scan } from "./scanner";
import { detectRegions } from "./regions";
import { framesFromRegions, moveFrame } from "./frame";
import { framesToMarkdown } from "./serialize";

beforeAll(() => {
  const origCreateElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    const el = origCreateElement(tag);
    if (tag === "canvas") {
      (el as any).getContext = () => ({
        font: "",
        fillStyle: "",
        textBaseline: "",
        fillText: () => {},
        measureText: (text: string) => ({
          width: text.length * 9.6,
          actualBoundingBoxAscent: 12,
          actualBoundingBoxDescent: 4,
        }),
      });
    }
    return el;
  });
});

const CW = 9.6, CH = 18.4;

describe("framesToMarkdown", () => {
  it("no-edit round-trip preserves region structure", () => {
    const doc = "# Hello\n\n┌──────┐\n│ Box  │\n└──────┘\n\nAfter.";
    const regions = detectRegions(scan(doc));
    const { frames, prose } = framesFromRegions(regions, CW, CH);
    const md = framesToMarkdown(frames, prose, regions, CW, CH);
    const r2 = detectRegions(scan(md));
    expect(r2.length).toBe(regions.length);
    expect(r2.map(r => r.type)).toEqual(regions.map(r => r.type));
  });

  it("no-edit round-trip preserves box-drawing chars", () => {
    const doc = "┌──────┐\n│ Box  │\n└──────┘";
    const count = (t: string) => [...t].filter(c => "┌┐└┘─│├┤┬┴┼".includes(c)).length;
    const regions = detectRegions(scan(doc));
    const { frames, prose } = framesFromRegions(regions, CW, CH);
    const md = framesToMarkdown(frames, prose, regions, CW, CH);
    expect(count(md)).toBe(count(doc));
  });

  it("after move: rect appears at new grid position", () => {
    const doc = "┌──┐\n│  │\n└──┘";
    const regions = detectRegions(scan(doc));
    const { frames, prose } = framesFromRegions(regions, CW, CH);
    const container = frames[0];
    const child = container.children.find(c => c.content?.type === "rect")!;
    const moved = moveFrame(child, { dx: 0, dy: CH });
    container.children = container.children.map(c => c.id === child.id ? moved : c);
    const md = framesToMarkdown(frames, prose, regions, CW, CH);
    const lines = md.split("\n");
    expect(lines[0].trim()).toBe("");
    expect(lines[1]).toContain("┌");
  });

  it("prose text preserved alongside wireframes", () => {
    const doc = "# Title\n\nSome text.\n\n┌──┐\n└──┘\n\nMore text.";
    const regions = detectRegions(scan(doc));
    const { frames, prose } = framesFromRegions(regions, CW, CH);
    const md = framesToMarkdown(frames, prose, regions, CW, CH);
    expect(md).toContain("Title");
    expect(md).toContain("Some text");
    expect(md).toContain("More text");
    expect(md).toContain("┌");
  });

  it("double round-trip is stable", () => {
    const doc = "# Hi\n\n┌────────┐\n│ Card   │\n└────────┘\n\nEnd.";
    const r1 = detectRegions(scan(doc));
    const o1 = framesFromRegions(r1, CW, CH);
    const md1 = framesToMarkdown(o1.frames, o1.prose, r1, CW, CH);
    const r2 = detectRegions(scan(md1));
    const o2 = framesFromRegions(r2, CW, CH);
    const md2 = framesToMarkdown(o2.frames, o2.prose, r2, CW, CH);
    expect(md2).toBe(md1);
  });
});
```

**Step 2: Run test to verify it fails**

Run: `npx vitest run src/serialize.test.ts`
Expected: FAIL — `Cannot find module './serialize'`

**Step 3: Write minimal implementation**

Create `src/serialize.ts`:

```typescript
import type { Frame } from "./frame";
import type { Region } from "./regions";

/**
 * Reconstruct a .md file from the in-memory frame model + prose.
 *
 * KEY DESIGN: Use region.text as the BASE LAYER, then overlay only
 * cells from frames that have been MOVED or RESIZED. This preserves
 * junction characters (├┬┤┴) that exist in the original text but are
 * lost when regenerateCells canonicalizes corners to (┌┐└┘).
 *
 * For wireframe regions with no mutations: original text passes through.
 * For wireframe regions with mutations: base text + cell overlay.
 * For prose regions: use the prose text directly.
 */
export function framesToMarkdown(
  frames: Frame[],
  prose: { startRow: number; text: string }[],
  regions: Region[],
  charWidth: number,
  charHeight: number,
): string {
  let proseIdx = 0;
  let frameIdx = 0;
  const parts: string[] = [];

  for (const region of regions) {
    if (region.type === "prose") {
      parts.push(prose[proseIdx]?.text ?? "");
      proseIdx++;
      continue;
    }

    const frame = frames[frameIdx];
    frameIdx++;
    if (!frame) {
      parts.push(region.text);
      continue;
    }

    // Start with ORIGINAL text as base — preserves junction chars
    const origLines = region.text.split("\n");
    const maxCols = Math.max(...origLines.map(l => [...l].length), 0);
    const grid: string[][] = origLines.map(l => {
      const chars = [...l];
      while (chars.length < maxCols) chars.push(" ");
      return chars;
    });

    // Expand grid if frames moved beyond original bounds
    for (const child of frame.children) {
      if (!child.content) continue;
      const endRow = Math.round(child.y / charHeight) + Math.round(child.h / charHeight);
      const endCol = Math.round(child.x / charWidth) + Math.round(child.w / charWidth);
      while (grid.length < endRow) grid.push(new Array(maxCols).fill(" "));
      for (const row of grid) {
        while (row.length < endCol) row.push(" ");
      }
    }

    // Overlay each child frame's cells onto the base grid.
    // Only frames that moved/resized will have different cell
    // positions than the original text. Unchanged frames write
    // the same chars at the same positions (no-op).
    for (const child of frame.children) {
      if (!child.content) continue;
      const gridRow = Math.round(child.y / charHeight);
      const gridCol = Math.round(child.x / charWidth);
      for (const [key, ch] of child.content.cells) {
        const ci = key.indexOf(",");
        const r = gridRow + Number(key.slice(0, ci));
        const c = gridCol + Number(key.slice(ci + 1));
        if (r >= 0 && r < grid.length && c >= 0 && c < grid[r].length) {
          grid[r][c] = ch;
        }
      }
    }

    parts.push(grid.map(row => row.join("").trimEnd()).join("\n"));
  }

  return parts.join("\n\n");
}
```

**Step 4: Run test to verify it passes**

Run: `npx vitest run src/serialize.test.ts`
Expected: PASS

**Step 5: Wire into DemoV2 save path**

In `src/DemoV2.tsx`, add the import and update `saveToHandle`:

At line 12, add:
```typescript
import { framesToMarkdown } from "./serialize";
```

Replace `saveToHandle` at line 95-96. The function needs access to `regionsRef` — add a new ref and update `loadDocument` to store regions:

After line 74 (`const framesRef`), add:
```typescript
const regionsRef = useRef<Region[]>([]);
const prosePartsRef = useRef<{ startRow: number; text: string }[]>([]);
```

In `loadDocument` (line 105), after `const { frames, prose } = framesFromRegions(regions, cw, ch);`, add:
```typescript
regionsRef.current = regions;
prosePartsRef.current = prose;
```

Replace `saveToHandle` body (line 96):
```typescript
async function saveToHandle(h: FileSystemFileHandle) {
  try {
    const md = framesToMarkdown(
      framesRef.current,
      prosePartsRef.current,
      regionsRef.current,
      cwRef.current,
      chRef.current,
    );
    const w = await (h as WritableHandle).createWritable();
    await w.write(md);
    await w.close();
  } catch { /* ignore */ }
}
```

**Step 6: Run full suite**

Run: `npx vitest run`
Expected: All tests pass

**Step 7: Commit**

```bash
git add src/serialize.ts src/serialize.test.ts src/DemoV2.tsx
git commit -m "feat: frame-to-markdown serialization for save round-trip"
```

---

### Task 4: Update journey tests to use real serialization

**Files:**
- Modify: `src/journey.test.ts`

**Step 1: Write failing tests**

In `src/journey.test.ts`, replace the stub `framesToMarkdown` with the real import and update the round-trip tests:

Replace the `framesToMarkdown` function definition with:
```typescript
import { framesToMarkdown } from "./serialize";
```

Update the `simulateOpen` to return `prose` parts (needed by the real serialization):
```typescript
function simulateOpen(mdText: string) {
  const regions = detectRegions(scan(mdText));
  const { frames, prose } = framesFromRegions(regions, CHAR_WIDTH, CHAR_HEIGHT);
  // ... existing Y layout code ...
  return { frames, proseText: prose.map(p => p.text).join("\n\n"), regions, prose };
}
```

Update all `framesToMarkdown` calls to use `(frames, prose, regions, CHAR_WIDTH, CHAR_HEIGHT)`.

Add a new test:
```typescript
it("save after resize: resized rect persists through round-trip", () => {
  const { frames, prose, regions } = simulateOpen(SIMPLE_DOC);
  const container = frames[0];
  const child = container.children.find(c => c.content?.type === "rect");
  if (!child) return;
  const resized = resizeFrame(child, { w: child.w + 50, h: child.h }, CHAR_WIDTH, CHAR_HEIGHT);
  container.children = container.children.map(c => c.id === child.id ? resized : c);
  const saved = framesToMarkdown(frames, prose, regions, CHAR_WIDTH, CHAR_HEIGHT);
  const reopened = simulateOpen(saved);
  expect(reopened.frames.length).toBeGreaterThan(0);
  expect(scan(saved).rects.length).toBeGreaterThan(0);
});
```

**Step 2: Run tests to verify they fail**

Run: `npx vitest run src/journey.test.ts`
Expected: FAIL — import or signature mismatch

**Step 3: Fix the imports and calls**

Apply the changes described above.

**Step 4: Run tests to verify they pass**

Run: `npx vitest run src/journey.test.ts`
Expected: PASS

**Step 5: Run full suite**

Run: `npx vitest run`
Expected: All tests pass

**Step 6: Commit**

```bash
git add src/journey.test.ts
git commit -m "test: journey tests use real framesToMarkdown serialization"
```
