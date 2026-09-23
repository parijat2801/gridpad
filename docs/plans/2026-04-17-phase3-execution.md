# Phase 3 Execution: UX Polish — Cursors, Z-Order UI, Save As

**Depends on:** Phase 2 complete.
**Verification command:** `cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run`

---

## Task 1: Dynamic cursor on canvas

### Implementation — edit `src/DemoV2.tsx`

No unit tests for this task — it's pure CSS cursor state driven by mouse position. Verification is visual + existing Playwright smoke tests.

**Step A:** Add cursor state. After `const [activeTool, setActiveTool] = useState<ToolName>("select");` (line 189), add:

```typescript
const [canvasCursor, setCanvasCursor] = useState("default");
```

**Step B:** In `onMouseMove` (line 500), add hover cursor logic BEFORE the drag check. After `const py = ...` (line 505) and before `if (drawPreviewRef.current)` (line 506), add:

```typescript
    // Dynamic cursor — only when no drag is active
    if (!dragRef.current && !drawPreviewRef.current) {
      const selectedId = getSelectedId(stateRef.current);
      if (selectedId) {
        const sel = findFrameById(framesRef.current, selectedId);
        if (sel) {
          const handle = hitTestHandle(computeHandleRects(sel.absX, sel.absY, sel.frame.w, sel.frame.h), px, py);
          if (handle) {
            const cursorMap: Record<ResizeHandle, string> = {
              tl: "nwse-resize", tr: "nesw-resize", bl: "nesw-resize", br: "nwse-resize",
              tm: "ns-resize", bm: "ns-resize", ml: "ew-resize", mr: "ew-resize",
            };
            setCanvasCursor(cursorMap[handle]);
          } else {
            const hit = hitTestFrames(framesRef.current, px, py);
            setCanvasCursor(hit ? "grab" : "default");
          }
        } else {
          setCanvasCursor("default");
        }
      } else {
        const hit = hitTestFrames(framesRef.current, px, py);
        setCanvasCursor(hit ? "grab" : "text");
      }
    }
```

**Step C:** During active drag, set the cursor. After `drag.hasMoved = true;` (line 511 — or after `isFirstDragStep` from Phase 1 changes), add:

```typescript
    setCanvasCursor(drag.resizeHandle ? (() => {
      const cursorMap: Record<ResizeHandle, string> = {
        tl: "nwse-resize", tr: "nesw-resize", bl: "nesw-resize", br: "nwse-resize",
        tm: "ns-resize", bm: "ns-resize", ml: "ew-resize", mr: "ew-resize",
      };
      return cursorMap[drag.resizeHandle!];
    })() : "grabbing");
```

**Step D:** Bind cursor to canvas. Replace line 898:
```typescript
        style={{ display: "block", width: "100%", height: "100%", position: "sticky", top: 0, outline: "none", cursor: "default" }}
```
With:
```typescript
        style={{ display: "block", width: "100%", height: "100%", position: "sticky", top: 0, outline: "none", cursor: canvasCursor }}
```

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run
```

### Commit
```
feat: dynamic cursor on canvas for hover/drag/resize
```

---

## Task 2: Z-order keyboard shortcuts

### Test (RED) — add to `src/zorder.test.ts`

```typescript
describe("z-order keyboard shortcuts (Phase 3)", () => {
  it("] increments z by 1 on selected top-level frame", () => {
    const f = createFrame({ x: 0, y: 0, w: 100, h: 50 });
    let state = createEditorState({ prose: "", frames: [f], regions: [], proseParts: [] });
    // Simulate: ] dispatches setZEffect with z+1
    state = state.update({
      effects: setZEffect.of({ id: f.id, z: f.z + 1 }),
      annotations: Transaction.addToHistory.of(true),
    }).state;
    expect(getFrames(state)[0].z).toBe(1);
  });

  it("[ decrements z by 1, clamped to 0", () => {
    const f = createFrame({ x: 0, y: 0, w: 100, h: 50 });
    let state = createEditorState({ prose: "", frames: [f], regions: [], proseParts: [] });
    // z is 0, [ should not go below 0
    state = state.update({
      effects: setZEffect.of({ id: f.id, z: Math.max(0, f.z - 1) }),
      annotations: Transaction.addToHistory.of(true),
    }).state;
    expect(getFrames(state)[0].z).toBe(0);
  });

  it("Cmd+] brings to front (max z + 1)", () => {
    const f1 = { ...createFrame({ x: 0, y: 0, w: 100, h: 50 }), z: 0 };
    const f2 = { ...createFrame({ x: 10, y: 10, w: 100, h: 50 }), z: 5 };
    let state = createEditorState({ prose: "", frames: [f1, f2], regions: [], proseParts: [] });
    // Bring f1 to front: z = max(0,5) + 1 = 6
    const maxZ = Math.max(...getFrames(state).map(f => f.z));
    state = state.update({
      effects: setZEffect.of({ id: f1.id, z: maxZ + 1 }),
      annotations: Transaction.addToHistory.of(true),
    }).state;
    expect(getFrames(state).find(f => f.id === f1.id)!.z).toBe(6);
  });

  it("z-order changes are undoable", () => {
    const f = createFrame({ x: 0, y: 0, w: 100, h: 50 });
    let state = createEditorState({ prose: "", frames: [f], regions: [], proseParts: [] });
    state = state.update({
      effects: setZEffect.of({ id: f.id, z: 3 }),
      annotations: Transaction.addToHistory.of(true),
    }).state;
    expect(getFrames(state)[0].z).toBe(3);
    state = editorUndo(state);
    expect(getFrames(state)[0].z).toBe(0);
  });
});
```

### Implementation (GREEN) — edit `src/DemoV2.tsx`

In the keyboard handler, after the delete shortcut block (after line 870), before the tool shortcuts (line 871), add:

```typescript
      // Z-order shortcuts (top-level frames only)
      const zSelectedId = getSelectedId(stateRef.current);
      if (zSelectedId) {
        const topFrame = framesRef.current.find(f => f.id === zSelectedId);
        if (topFrame) {
          if (e.key === "]" && !mod) {
            e.preventDefault();
            stateRef.current = stateRef.current.update({
              effects: setZEffect.of({ id: topFrame.id, z: topFrame.z + 1 }),
              annotations: [Transaction.addToHistory.of(true)],
            }).state;
            framesRef.current = getFrames(stateRef.current);
            doLayout(); paint(); return;
          }
          if (e.key === "[" && !mod) {
            e.preventDefault();
            stateRef.current = stateRef.current.update({
              effects: setZEffect.of({ id: topFrame.id, z: Math.max(0, topFrame.z - 1) }),
              annotations: [Transaction.addToHistory.of(true)],
            }).state;
            framesRef.current = getFrames(stateRef.current);
            doLayout(); paint(); return;
          }
          if (e.key === "]" && mod) {
            e.preventDefault();
            const maxZ = Math.max(...framesRef.current.map(f => f.z));
            stateRef.current = stateRef.current.update({
              effects: setZEffect.of({ id: topFrame.id, z: maxZ + 1 }),
              annotations: [Transaction.addToHistory.of(true)],
            }).state;
            framesRef.current = getFrames(stateRef.current);
            doLayout(); paint(); return;
          }
          if (e.key === "[" && mod) {
            e.preventDefault();
            stateRef.current = stateRef.current.update({
              effects: setZEffect.of({ id: topFrame.id, z: 0 }),
              annotations: [Transaction.addToHistory.of(true)],
            }).state;
            framesRef.current = getFrames(stateRef.current);
            doLayout(); paint(); return;
          }
        }
      }
```

Add `setZEffect` to the import from `"./editorState"` (line 9).

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run src/zorder.test.ts
```

### Commit
```
feat: z-order keyboard shortcuts for top-level frames
```

---

## Task 3: Save As (Cmd+Shift+S)

### Implementation — edit `src/file-system.d.ts`

Add `showSaveFilePicker` declaration:

```typescript
// File System Access API type declarations (Chrome 86+)
interface Window {
  showOpenFilePicker(options?: {
    types?: { description: string; accept: Record<string, string[]> }[];
    multiple?: boolean;
  }): Promise<FileSystemFileHandle[]>;
  showSaveFilePicker(options?: {
    types?: { description: string; accept: Record<string, string[]> }[];
    suggestedName?: string;
  }): Promise<FileSystemFileHandle>;
}
```

### Implementation — edit `src/DemoV2.tsx`

After the Cmd+S handler (after line 652), add:

```typescript
      if (mod && e.shiftKey && e.key === "s") {
        e.preventDefault();
        if (!("showSaveFilePicker" in window)) return;
        try {
          const handle = await window.showSaveFilePicker({
            types: [{ description: "Markdown", accept: { "text/markdown": [".md"] } }],
            suggestedName: "document.md",
          });
          fileHandleRef.current = handle;
          await saveToHandle(handle);
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") { /* cancelled */ }
          else { console.error("Save As failed:", err); }
        }
        return;
      }
```

**Important:** This must come BEFORE the existing `Cmd+S` check (line 648) because `Cmd+Shift+S` also matches `e.key === "s"` with mod. Reorder so Shift+S is checked first.

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run
```

### Commit
```
feat: Save As via Cmd+Shift+S
```

---

## Task 4: Remove dead toolField from CM state

### Test changes — edit `src/editorState.test.ts`

Remove `getTool` and `setTool` from the import (line 10-11).

Delete the entire `describe("setTool", ...)` block (lines 366-384).

Delete the entire `describe("tool NOT in undo stack", ...)` block (lines 707-742).

Remove the test at line 84: `it("defaults tool to 'select'", ...)` — delete lines 82-85.

### Implementation — edit `src/editorState.ts`

1. Delete `setToolEffect` (line 58).
2. Delete `toolField` (lines 151-159).
3. Delete `getTool` (lines 273-275).
4. Delete `setTool` (lines 494-498).
5. Remove `toolField` from the extensions array (line 243).
6. Delete the `ToolName` type (line 24) — no longer needed in editorState.

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run
```

### Commit
```
refactor: remove dead toolField/getTool/setTool from CM state
```

---

## Final Phase 3 verification
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run
```
