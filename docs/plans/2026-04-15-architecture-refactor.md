# Gridpad Architecture Refactor — Master Plan

**Goal:** Replace DemoV2's 18-ref, 13-mutation-site, 609-line monolith with a
testable state machine backed by proven libraries. Fix all P0–P3 issues from
the codebase audit. Delete ~1300 lines of dead code.

**End state:** EditorState (CodeMirror state for prose, zustand for frames) →
thin React shell → canvas. Undo/redo, reliable cursor, clean codebase.

---

## Current State (what we're starting from)

```
3,127 lines source | 6,107 lines tests | 376 passing tests
~1,300 lines dead code (layers.ts, diff.ts, identity.ts)
DemoV2: 609 lines, 18 refs, 13 mutation sites, no undo
```

### What works well (don't touch)
- Scanner (ASCII box tracing) — 527 lines, 544 lines of tests
- Pretext reflow (reflowMetadata, paintVisibleLines) — 174 lines
- Frame model (frame.ts) — 293 lines, 438 lines of tests
- Canvas rendering (frameRenderer.ts) — 106 lines
- Serialize (framesToMarkdown) — 183 lines
- Virtual scroll — just shipped on feature/virtual-scroll

### What's broken (the audit)
- P0: Cursor unreliable, editing flaky (DemoV2 complexity)
- P1: No z-order, no background fill, overlap = character soup
- P2: ~1300 lines dead Layer code (replaced by Frame, never deleted)
- P3: DemoV2 too large, no undo, no state management

---

## New Libraries

| Library | Version | Size | Purpose |
|---------|---------|------|---------|
| `@codemirror/state` | 6.6.0 | 142KB | Prose text model, cursor, selection, transactions |
| `@codemirror/commands` | 6.8.0 | 85KB | Undo/redo (history extension) |
| `zustand` | 5.0.12 | 3KB | Frame state, viewport, tool, scroll |
| `zundo` | 2.3.0 | 2KB | Undo middleware for zustand (frame operations) |

All verified to work headlessly (no DOM) — tests stay in vitest, no jsdom needed.

---

## Phases

### Phase 1: Dead Code Deletion (P2)

**Risk: Zero.** Only deletes unreachable code.

1. Delete `diff.ts`, `diff.test.ts` — 632 lines. Only imported by its own tests.
2. Delete `identity.ts`, `identity.test.ts` — 143 lines. Only imported by diff.ts and its tests.
3. Remove dead exports from `layers.ts`: `moveLayer`, `moveLayerCascading`,
   `deleteLayer`, `toggleVisible`, `compositeLayers`, `compositeLayersWithOwnership`,
   `layerToText`, `isEffectivelyVisible`, `recomputeBbox`. Keep: `regenerateCells`,
   `buildLineCells`, `buildTextCells`, `buildLayersFromScan`, `LIGHT_RECT_STYLE`,
   `RectStyle`, `Layer`, `LayerType`.
4. Remove dead tests from `layers.test.ts` that test deleted functions.
5. Remove `munkres-js` from dependencies (only used by diff.ts).
6. Run full suite — should still be 376 passing (minus deleted test count).

**Lines deleted:** ~1,300 (production + tests)

### Phase 2: Merge detectRegions + framesFromRegions (P2 cont.)

**Risk: Low.** Pure refactor with existing tests as safety net.

1. Create `scanToFrames(text, charWidth, charHeight): { frames, prose, regions }` that
   combines `scan → detectRegions → framesFromRegions` into one call.
2. Inline `buildLayersFromScan` into the pipeline — Layer becomes a transient
   intermediate, not a stored type.
3. Update DemoV2.loadDocument, journey.test.ts simulateOpen, and all callers.
4. If Layer type is no longer stored anywhere, delete the remaining Layer interface.
5. Run full suite.

### Phase 3: EditorState — prose model with CodeMirror (P3)

**Risk: Medium.** New dependency, new state model for prose.

Create `src/editorState.ts`:
- `ProseState` wraps `@codemirror/state.EditorState`
- `createProseState(text)` → initial state with history extension
- `proseInsert(state, pos, text)` → new state via transaction
- `proseDelete(state, from, to)` → new state via transaction
- `proseCursorTo(state, pos)` → new state with selection
- `proseUndo(state)` / `proseRedo(state)` → undo/redo
- Position converters: `rowColToPos(doc, row, col)` ↔ `posToRowCol(doc, pos)`

Key invariant: Pretext `segmentIndex` maps to CM `doc.line(n)` when text is
prepared with `\n` delimiters. Verify this with tests.

Write `src/editorState.test.ts` — test all operations headlessly. Test position
mapping between CM and Pretext cursor format.

### Phase 4: EditorState — frame model with zustand (P3)

**Risk: Medium.** New dependency, new state model for frames.

Create `src/frameStore.ts`:
- zustand store: `{ frames, selectedId, tool, viewport, scrollTop }`
- Actions: `moveFrame`, `resizeFrame`, `selectFrame`, `deleteFrame`,
  `addFrame`, `setTool`, `setViewport`, `setScroll`
- zundo middleware for undo/redo on frame operations
- No React refs — all state in the store

Write `src/frameStore.test.ts` — test all actions.

### Phase 5: Unified dispatch + DemoV2 rewrite (P3)

**Risk: High.** This is the big swap — replacing all refs with store reads.

Create `src/editorDispatch.ts`:
- `dispatch(action)` — routes to CM state or zustand depending on action type
- Actions: `{ type: "insertChar", char }`, `{ type: "deleteChar" }`,
  `{ type: "moveCursor", row, col }`, `{ type: "dragFrame", id, dx, dy }`, etc.
- Unified undo: `dispatch({ type: "undo" })` undoes the last action regardless
  of whether it was prose or frame

Rewrite `src/DemoV2.tsx` (~150 lines target):
- Canvas render reads from both stores
- Mouse/keyboard events → `dispatch(action)`
- No business logic, no refs (except canvasRef for DOM access)
- `paint()` reads prose state from CM, frame state from zustand

### Phase 6: Z-order + overlap (P1)

**Risk: Low.** Straightforward feature on clean architecture.

1. Add `z: number` to Frame interface
2. Sort frames by z before painting
3. Paint background `fillRect` per frame before drawing characters
4. Hit test in reverse z-order (topmost first)
5. `dispatch({ type: "bringToFront", id })` / `sendToBack`

### Phase 7: Cleanup (P4)

1. Extract shared canvas mock from 4 test files into `src/test-utils.ts`
2. Delete `src/_crash.test.ts` (temporary diagnostic)
3. Final line count audit — target: <2,000 lines source, <5,000 lines tests

---

## Execution Strategy

- **Phase 1–2:** Pure deletion + refactor. Run by agents, reviewed by human.
  Branch: `feature/dead-code-cleanup`
- **Phase 3–4:** New modules built alongside DemoV2 (shadow, don't replace).
  Full test coverage before integration. Branch: `feature/editor-state`
- **Phase 5:** The big swap. Must be done carefully, one interaction at a time.
  Branch: `feature/demo-rewrite`
- **Phase 6–7:** Features + polish. Branch: `feature/z-order`

Each phase gets its own detailed plan with TDD steps, exact file paths, and
test code. Each phase is independently mergeable.

---

## Success Criteria

| Metric | Before | After |
|--------|--------|-------|
| Source lines | 3,127 | <2,000 |
| DemoV2 lines | 609 | <150 |
| Mutation sites | 13 (fire-and-forget) | 1 (dispatch) |
| Refs in DemoV2 | 18 | 1 (canvasRef) |
| Undo/redo | None | Full (prose + frames) |
| Cursor reliability | Flaky | Solid (CM-backed) |
| Dead code | ~1,300 lines | 0 |
| Test count | 376 | 400+ (new state tests) |
| Refs in DemoV2 | 20 (corrected) | 1 (canvasRef) |

---

## Review Errata (from consistency review)

Issues found by cross-checking all three phase plans against actual source code.
Each must be addressed before execution.

### E1: Unified undo requires shared action log

Master plan promises "one Cmd+Z undoes last action regardless of prose/frame."
CM history and zundo have no cross-domain ordering. **Fix:** Add a shared
`actionLog: { domain: "prose" | "frame", timestamp: number }[]` in
`editorDispatch.ts`. `dispatch({ type: "undo" })` checks the last entry and
routes to `proseUndo` or `frameStore.undo()`. Phase 5 plan must spec this.

### E2: `regions` needs a store for serialization

`framesToMarkdown(frames, prose, regions, cw, ch)` requires regions.
After Phase 5, regions live nowhere. **Fix:** Add `regions: Region[]` and
`proseParts: { startRow, text }[]` to zustand store. Set on file open.

### E3: `framesFromRegions` must be rewritten in Phase 2

`framesFromRegions` reads `region.layers ?? []`. Removing `Region.layers`
breaks it. Phase 2 must include a task to rewrite `framesFromRegions` to
derive frames directly from scan data, not from pre-built layers.

### E4: `proseCursor.ts` deletion missing

Becomes dead after Phase 3. Add to Phase 7 cleanup: delete `proseCursor.ts`
and `proseCursor.test.ts` (~112 lines).

### E5: Reflow invalidation unplanned

`reflowMetadata` must run when prose or frames change. **Fix:** In the new
architecture, `editorDispatch` calls `reflowMetadata` after any prose or
frame mutation and stores result in zustand (`reflowMeta: ReflowMetadata`).
Paint reads from store. Phase 5 plan must spec this.

### E6: Phase 5.3.1 has no intermediate testable state

All 4 connections (CM → atom → renderState → paintCanvas) must work at once.
**Fix:** Phase 5.3.1 should first wire a READ-ONLY path (CM state → display
on canvas, no editing). Then add editing in a second sub-step. This creates
an intermediate checkpoint.

### E7: Minor naming/counting fixes

- Ref count is 20, not 18 (missing: `lastClickRef`, `prosePartsRef`)
- `tool` vs `activeTool` — normalize to `activeTool` everywhere
- `_crash.test.ts` may already be deleted — check before attempting removal
- `buildTextCells` needs canonical home in `frame.ts` before DemoV2 rewrite
- `drawPreview`/`textPlacement` as module-level state in dispatch is OK but
  document the layering choice explicitly
