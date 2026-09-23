# Phase 1 Execution: Frame Model Bugs

**Verification command:** `cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run`

---

## Task 1: Recursive deleteFrameEffect

### Test (RED) — add to `src/editorState.test.ts`

Add this `describe` block after the existing `applyDeleteFrame` describe (after line 364):

```typescript
describe("applyDeleteFrame — recursive (Phase 1)", () => {
  it("deletes a child inside a container", () => {
    const child1 = createFrame({ x: 0, y: 0, w: 30, h: 30 });
    const child2 = createFrame({ x: 40, y: 0, w: 30, h: 30 });
    const container: Frame = {
      ...createFrame({ x: 0, y: 0, w: 100, h: 100 }),
      children: [child1, child2],
    };
    const s0 = createEditorState({ prose: "", frames: [container], regions: [], proseParts: [] });
    const s1 = applyDeleteFrame(s0, child1.id);
    const frames = getFrames(s1);
    expect(frames).toHaveLength(1); // container still exists
    expect(frames[0].children).toHaveLength(1); // only child2 remains
    expect(frames[0].children[0].id).toBe(child2.id);
  });

  it("deletes a deeply nested child", () => {
    const grandchild = createFrame({ x: 0, y: 0, w: 10, h: 10 });
    const child: Frame = {
      ...createFrame({ x: 0, y: 0, w: 50, h: 50 }),
      children: [grandchild],
    };
    const container: Frame = {
      ...createFrame({ x: 0, y: 0, w: 100, h: 100 }),
      children: [child],
    };
    const s0 = createEditorState({ prose: "", frames: [container], regions: [], proseParts: [] });
    const s1 = applyDeleteFrame(s0, grandchild.id);
    const frames = getFrames(s1);
    expect(frames).toHaveLength(1);
    expect(frames[0].children).toHaveLength(1);
    expect(frames[0].children[0].children).toHaveLength(0);
  });

  it("still deletes top-level frames (regression)", () => {
    const f = createFrame({ x: 0, y: 0, w: 50, h: 50 });
    const s0 = createEditorState({ prose: "", frames: [f], regions: [], proseParts: [] });
    const s1 = applyDeleteFrame(s0, f.id);
    expect(getFrames(s1)).toHaveLength(0);
  });

  it("undo restores deleted child", () => {
    const child = createFrame({ x: 0, y: 0, w: 30, h: 30 });
    const container: Frame = {
      ...createFrame({ x: 0, y: 0, w: 100, h: 100 }),
      children: [child],
    };
    const s0 = createEditorState({ prose: "", frames: [container], regions: [], proseParts: [] });
    const s1 = applyDeleteFrame(s0, child.id);
    expect(getFrames(s1)[0].children).toHaveLength(0);
    const s2 = editorUndo(s1);
    expect(getFrames(s2)[0].children).toHaveLength(1);
    expect(getFrames(s2)[0].children[0].id).toBe(child.id);
  });
});
```

Import needed: `import type { Frame } from "./frame";` — add to the existing import from `"./frame"` at line 41:
```typescript
import { createFrame, createTextFrame, type Frame } from "./frame";
```

### Implementation (GREEN) — edit `src/editorState.ts`

Replace lines 106-107:
```typescript
      } else if (e.is(deleteFrameEffect)) {
        result = result.filter((f) => f.id !== e.value.id);
```

With:
```typescript
      } else if (e.is(deleteFrameEffect)) {
        const removeById = (frames: Frame[]): Frame[] => {
          const filtered = frames.filter(f => f.id !== e.value.id);
          return filtered.map(f =>
            f.children.length > 0
              ? { ...f, children: removeById(f.children) }
              : f
          );
        };
        result = removeById(result);
```

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run src/editorState.test.ts
```

### Commit
```
fix: recursive deleteFrameEffect for nested frames
```

---

## Task 2: Clear selection/textEdit on frame delete

### Test (RED) — add to `src/editorState.test.ts`

Add after the Task 1 tests:

```typescript
describe("delete clears selection and textEdit (Phase 1)", () => {
  it("deleting selected frame clears selectedId", () => {
    const f = createFrame({ x: 0, y: 0, w: 50, h: 50 });
    let state = createEditorState({ prose: "", frames: [f], regions: [], proseParts: [] });
    state = state.update({ effects: selectFrameEffect.of(f.id) }).state;
    expect(getSelectedId(state)).toBe(f.id);
    state = applyDeleteFrame(state, f.id);
    expect(getSelectedId(state)).toBeNull();
  });

  it("deleting frame being text-edited clears textEdit", () => {
    const f = createTextFrame({ text: "hi", row: 0, col: 0, charWidth: 10, charHeight: 20 });
    let state = createEditorState({ prose: "", frames: [f], regions: [], proseParts: [] });
    state = state.update({
      effects: [selectFrameEffect.of(f.id), setTextEditEffect.of({ frameId: f.id, col: 0 })],
    }).state;
    expect(getTextEdit(state)).not.toBeNull();
    state = applyDeleteFrame(state, f.id);
    expect(getTextEdit(state)).toBeNull();
    expect(getSelectedId(state)).toBeNull();
  });

  it("deleting unrelated frame does not clear selection", () => {
    const f1 = createFrame({ x: 0, y: 0, w: 50, h: 50 });
    const f2 = createFrame({ x: 100, y: 0, w: 50, h: 50 });
    let state = createEditorState({ prose: "", frames: [f1, f2], regions: [], proseParts: [] });
    state = state.update({ effects: selectFrameEffect.of(f1.id) }).state;
    state = applyDeleteFrame(state, f2.id);
    expect(getSelectedId(state)).toBe(f1.id);
  });
});
```

### Implementation (GREEN) — edit `src/editorState.ts`

Change `applyDeleteFrame` (lines 487-492) to bundle clear effects:

```typescript
export function applyDeleteFrame(state: EditorState, id: string): EditorState {
  const effects: StateEffect<unknown>[] = [deleteFrameEffect.of({ id })];
  if (getSelectedId(state) === id) {
    effects.push(selectFrameEffect.of(null));
  }
  const te = getTextEdit(state);
  if (te && te.frameId === id) {
    effects.push(setTextEditEffect.of(null));
  }
  return state.update({
    effects,
    annotations: Transaction.addToHistory.of(true),
  }).state;
}
```

Add import for `StateEffect` — already imported at line 9.

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run src/editorState.test.ts
```

### Commit
```
fix: clear selection and textEdit when deleting a frame
```

---

## Task 3: Undoable move/resize drags

### Test (RED) — add to `src/editorState.test.ts`

```typescript
describe("drag undo — history=false then history=true (Phase 1)", () => {
  it("move: first step with history=true captures pre-drag state for undo", () => {
    const frame = createFrame({ x: 10, y: 20, w: 100, h: 50 });
    let state = createEditorState({ prose: "", frames: [frame], regions: [], proseParts: [] });

    // First drag step — history=true (captures pre-drag snapshot)
    state = state.update({
      effects: moveFrameEffect.of({ id: frame.id, dx: 5, dy: 5 }),
      annotations: Transaction.addToHistory.of(true),
    }).state;
    expect(getFrames(state)[0].x).toBe(15);

    // Subsequent drag steps — history=false
    state = state.update({
      effects: moveFrameEffect.of({ id: frame.id, dx: 10, dy: 10 }),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    expect(getFrames(state)[0].x).toBe(25);

    state = state.update({
      effects: moveFrameEffect.of({ id: frame.id, dx: 5, dy: 5 }),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    expect(getFrames(state)[0].x).toBe(30);

    // Undo should revert ALL the way back to pre-drag state
    const undone = editorUndo(state);
    expect(getFrames(undone)[0].x).toBe(10);
    expect(getFrames(undone)[0].y).toBe(20);
  });

  it("resize: first step with history=true captures pre-drag state for undo", () => {
    const frame = createFrame({ x: 0, y: 0, w: 100, h: 100 });
    let state = createEditorState({ prose: "", frames: [frame], regions: [], proseParts: [] });

    // First resize step — history=true
    state = state.update({
      effects: resizeFrameEffect.of({ id: frame.id, w: 120, h: 120, charWidth: 10, charHeight: 20 }),
      annotations: Transaction.addToHistory.of(true),
    }).state;

    // Subsequent resize steps — history=false
    state = state.update({
      effects: resizeFrameEffect.of({ id: frame.id, w: 150, h: 150, charWidth: 10, charHeight: 20 }),
      annotations: Transaction.addToHistory.of(false),
    }).state;

    // Undo should revert to pre-drag dimensions
    const undone = editorUndo(state);
    expect(getFrames(undone)[0].w).toBe(100);
    expect(getFrames(undone)[0].h).toBe(100);
  });
});
```

### Implementation (GREEN) — edit `src/DemoV2.tsx`

**Move drags (onMouseMove, lines 543-556):** Change the `annotations` from always `false` to `true` on the first move:

Replace lines 550-555:
```typescript
      if (frameDx !== 0 || frameDy !== 0) {
        stateRef.current = stateRef.current.update({
          effects: moveFrameEffect.of({ id: drag.frameId, dx: frameDx, dy: frameDy }),
          annotations: [Transaction.addToHistory.of(false)],
        }).state;
        framesRef.current = getFrames(stateRef.current);
```

With:
```typescript
      if (frameDx !== 0 || frameDy !== 0) {
        const isFirstMove = !drag.hasMoved;
        stateRef.current = stateRef.current.update({
          effects: moveFrameEffect.of({ id: drag.frameId, dx: frameDx, dy: frameDy }),
          annotations: [Transaction.addToHistory.of(isFirstMove)],
        }).state;
        framesRef.current = getFrames(stateRef.current);
```

Wait — `drag.hasMoved` is set to `true` on line 511 BEFORE we get here. So by the time we reach this code, `hasMoved` is already true even for the first move. We need to check before the flag is set.

**Corrected approach:** The `hasMoved` flag is set on line 511 (`drag.hasMoved = true;`). The history annotation for both move and resize branches should be `!wasPreviouslyMoved` where we capture that BEFORE line 511.

Replace lines 510-511:
```typescript
    if (!drag.hasMoved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    drag.hasMoved = true;
```

With:
```typescript
    if (!drag.hasMoved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    const isFirstDragStep = !drag.hasMoved;
    drag.hasMoved = true;
```

Then use `isFirstDragStep` in both branches:

**Resize branch (line 540):** Replace:
```typescript
        annotations: [Transaction.addToHistory.of(false)],
```
With:
```typescript
        annotations: [Transaction.addToHistory.of(isFirstDragStep)],
```

**Move branch (line 553):** Replace:
```typescript
          annotations: [Transaction.addToHistory.of(false)],
```
With:
```typescript
          annotations: [Transaction.addToHistory.of(isFirstDragStep)],
```

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run src/editorState.test.ts
```

### Commit
```
fix: make move/resize drags undoable via first-step history capture
```

---

## Task 4: Recursive setZEffect

### Test (RED) — add to `src/zorder.test.ts`

Add after the existing tests (after line 91):

```typescript
describe("setZEffect — recursive (Phase 1)", () => {
  it("updates z on a child frame inside a container", () => {
    const child = createFrame({ x: 0, y: 0, w: 30, h: 30 });
    const container: Frame = {
      ...createFrame({ x: 0, y: 0, w: 100, h: 100 }),
      children: [child],
    };
    let state = createEditorState({
      prose: "",
      frames: [container],
      regions: [],
      proseParts: [],
    });
    state = state.update({
      effects: setZEffect.of({ id: child.id, z: 7 }),
      annotations: Transaction.addToHistory.of(true),
    }).state;
    expect(getFrames(state)[0].children[0].z).toBe(7);
  });
});
```

Add `type Frame` import at top of `src/zorder.test.ts`:
```typescript
import { createFrame, createRectFrame, hitTestFrames, type Frame } from "./frame";
```

### Implementation (GREEN) — edit `src/editorState.ts`

Replace line 109:
```typescript
        result = result.map(f => f.id === e.value.id ? { ...f, z: e.value.z } : f);
```

With:
```typescript
        const applyZ = (f: Frame): Frame => {
          if (f.id === e.value.id) return { ...f, z: e.value.z };
          if (f.children.length > 0) return { ...f, children: f.children.map(applyZ) };
          return f;
        };
        result = result.map(applyZ);
```

### Verify
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run src/zorder.test.ts src/editorState.test.ts
```

### Commit
```
fix: recursive setZEffect for nested frames
```

---

## Final Phase 1 verification
```bash
cd /Users/parijat/dev/gridpad-phase-exec && npx vitest run
```
