# Plan Review: Figma-style drag architecture

**Reviewer:** staff-engineer pass, codebase-first  
**Plan file:** `docs/plans/2026-04-30-figma-drag-architecture.md`  
**Branch:** `unified-document` worktree, `harness_fixes`

---

## 1. What's Good

**Rule 8 (freeze surroundings mid-drag) is the right diagnosis** (plan lines 8, 21–22). The audit confirmed that `moveFrameEffect` currently triggers `mergeOverlappingBands` on every tick (editorState.ts:181), `unifiedDocSync` emits rotation doc-changes on every tick (editorState.ts:661–727), and docOffset shifts cascade to siblings via `mapPos`. These are the actual root causes of the per-tick corruption the plan is targeting. The decision to freeze all of this mid-drag and commit once at drop is architecturally correct and matches how Figma handles mid-gesture state.

**`dropDecision.ts` as a pure module** (plan lines 11–13, 43–44) is the right separation of concerns. Today, the reparent decision is inline in `onMouseUp` (DemoV2.tsx:741–769) and is hard to test — it mixes `hitTestFrames`, size guards, and `applyReparentFrame` calls in one block. Extracting the policy into a pure function with a discriminated-union return is testable, auditable, and the right layer. The discriminated union (`noop | move-within-parent | demote-into | promote-to-top-level`) maps cleanly to the four existing codepaths.

**`dragPreviewEffect` skipping history** (plan lines 9, 19) is correct. The current drag path dispatches `moveFrameEffect` per tick with `Transaction.addToHistory.of(isFirstDragStep)` (DemoV2.tsx:644–647). This means every tick after the first is already history-false for moves, but it still runs through `unifiedDocSync` fully. The plan's `dragPreviewEffect` makes the intent explicit: preview effects are not history-worthy and don't trigger doc surgery.

**Size guard as leaf-to-leaf, not top-ancestor-to-top-ancestor** (plan lines 13, 15). The current `onMouseUp` code (DemoV2.tsx:753–756) compares `hitTopLevel.gridW > draggedFrame.gridW` — it uses the top-level ancestor hit for the target and the dragged frame directly. The plan correctly identifies that text labels need to be walked up to their container before the size check, and that the relevant comparison is leaf-to-leaf. This avoids the bug where dragging a small rect near a large wireframe's text label incorrectly rejects the drop.

**`USE_FIGMA_DRAG` compile-time flag for A/B** (plan lines 33, 64) is the right migration strategy given the harness suite exists. Both paths staying in `onMouseMove`/`onMouseUp` until the new path is green is a short-term burden but a safer commitment than a big-bang cutover with 131 harness tests watching.

---

## 2. Pushback (ordered by blast radius)

### 1. `dragPreviewEffect` + `isDragging` flag touches `framesField.update` — that function is already 294 lines

The plan adds `dragPreviewEffect` to `editorState.ts` and gates `mergeOverlappingBands` behind `isDragging` inside `framesField.update` (plan line 46). `framesField.update` is already ~294 lines (editorState.ts:136–430). Adding another effect branch and the `isDragging` annotation check pushes it further past the 60-line rule. The plan quotes "~50 lines added" but doesn't account for the fact that adding to an already-oversized function creates tech debt compounding.

**Alternative:** Extract `mergeOverlappingBands` into its own `framesField.update` tail call that checks an `isDraggingAnnotation` before running — a 5-line wrapper rather than inline conditional. Also, `dragPreviewEffect` should be processed in a separate named helper called from within `framesField.update`. This keeps each logical block under 60 lines and makes the drag-freeze toggle explicit and auditable.

**What you save:** Avoids a >300-line field update function; the drag-freeze logic is greppable as one named thing.

### 2. The plan conflates two distinct invariants when it says `unifiedDocSync` "early-returns when the only frame effect is preview"

The plan (line 46) says `unifiedDocSync` early-returns for `dragPreviewEffect`. But the actual `unifiedDocSync` in editorState.ts:602–833 has TWO responsibilities: (a) doc changes for frame mutations, and (b) synthesizing `extraEffects` like `relocateFrameEffect` and band-resize push-physics. The plan says to freeze "doc surgery" during drag, but doesn't specify whether `relocateFrameEffect` synthesis also freezes. If it doesn't freeze, `framesField.update` will still see a `relocateFrameEffect` and update `docOffset` mid-drag — the very thing the plan is supposed to eliminate.

**Alternative:** The `unifiedDocSync` early-return must be explicit: when the transaction contains `dragPreviewEffect`, return `tr` unchanged — no `allChanges`, no `extraEffects`. Document this in a comment so a future maintainer doesn't "fix" it by adding relocate-synthesis back.

**What you save:** Prevents a subtle re-introduction of the mid-drag docOffset mutation the freeze is meant to block.

### 3. The "move-within-parent" path in `decideDropTarget` needs to handle the band's coordinate system correctly

The plan (lines 17, 19) says `move-within-parent` returns `{ kind: "move-within-parent", newGridRow, newGridCol }` and the commit dispatches "a single `moveFrameEffect` with the absolute delta." But for a rect inside a band, `moveFrameEffect` operates in parent-relative coords (the effect handler uses `frame.gridRow + delta.dRow`). The "absolute delta from drag-start to drop" is in absolute canvas pixels. The conversion from absolute drop-position to parent-relative delta requires knowing the parent's absolute position — which means `decideDropTarget` needs to thread the parent's absolute position through, or the caller does the conversion after receiving the decision.

The plan says `decideDropTarget` is pure and takes `{ cursorPx, cursorPy, draggedFrame, frames, ... }`. But the commit caller needs the parent's absolute gridRow to compute the relative delta. The plan doesn't specify where this conversion happens.

**Alternative:** Have `decideDropTarget` return the already-computed parent-relative `{ dRow, dCol }` in the `move-within-parent` arm, not the absolute position. The pure function has `frames` in scope and can resolve parent coords internally.

**What you save:** Avoids an unspecified coordinate-space conversion at the call site that's likely to produce off-by-one grid errors.

### 4. Rule 14's `USE_FIGMA_DRAG` env-var flip for Vitest is not implementable as described

Plan line 33: "vitest and harness runs flip it via env var, production ships with the flag on." But the plan also says "flag is a `const` at the top of `DemoV2.tsx`, not a runtime setting." A `const` at the top of a `.tsx` module cannot be flipped by env var in a Vitest unit-test run — Vitest imports the compiled module, not a runtime env-gated branch. The harness Playwright tests talk to a real browser, where Vite can inject the env var at build time, but unit tests in Vitest can't change module-level `const` values between test files in the same run.

**Alternative:** Either make the flag a Vite define (`import.meta.env.VITE_FIGMA_DRAG === "true"`) which Vite substitutes at build time for both browser and vitest runs, or scope the flag to just `DemoV2.tsx` (which unit tests don't import — only harness tests do) and don't claim vitest uses it. The unit test coverage is for `dropDecision.ts` in isolation, which needs no flag.

**What you save:** Avoids discovering the flag doesn't work in vitest mid-implementation.

---

## 3. Consistency Issues

**`dragPreviewEffect` in the files table vs. the "What does NOT change" section.** Plan lines 52–58 list `src/frame.ts` and `src/editorState.ts` `applyReparentFrame` as unchanged. But the files table (line 46) explicitly adds `dragPreviewEffect` and `isDraggingField` to `editorState.ts`. The "What does NOT change" section says "applyReparentFrame... only the trigger point and the gating logic change" — but the gating logic IS in `editorState.ts`, which IS changing. This isn't wrong, but the section labelled "does NOT change" would be clearer if it said "applyReparentFrame does not change" rather than implying `editorState.ts` is untouched.

**`decideDropTarget` takes `draggedFrame` (a Frame) vs. the multi-select hint to take `draggedBbox`.** Plan line 11 shows the signature as `{ draggedFrame, frames, ... }`, but line 67 says "write `decideDropTarget` to take a `draggedBbox` parameter (not a `draggedFrame`) — it's free architecture insurance." These two descriptions conflict. The files table doesn't resolve it. Pick one canonical signature for `dropDecision.ts` and use it everywhere in the plan.

**Auto-scroll RAF loop placement.** Plan line 29 says "New helper in `DemoV2.tsx` or an extracted module." The files table (line 45) lists the change as part of `DemoV2.tsx` only. `DemoV2.tsx` is already 1,290 lines. If the auto-scroll loop adds ~30 lines, the file stays under the 1,290 line cap but is not meaningfully smaller. The plan should decide: is auto-scroll extracted or not? The "or" leaves it open and the implementer will default to inline.

**The drop indicator paint-pass changes are described in rule 9 but omitted from the files table risk entry.** The files table says `DemoV2.tsx` adds the "paint-pass rendering of the drop indicator" but the risks section (line 65) calls this out as "the first time the paint pass becomes drag-aware." The actual `paint()` function (DemoV2.tsx:286–383) currently reads `dragRef` zero times — the plan must add a `dragRef.current?.lastDecision` read and a `strokeRect` call. The paint function is ~100 lines today; adding the indicator render keeps it under 120, which is still over 60 but not worse than today. Flag for extraction regardless.

**Escape-during-drag listener leak.** The risks section (line 69) mentions verifying no listener leak "in the escape-during-drag path" but no `onKeyDown` escape handler is described anywhere in the plan body (rules 1–16) or files table. If the plan intends to support Escape-cancels-drag, it needs a rule. If not, the risk acknowledgement is misleading.

---

## 4. Unanswered Questions

**Assumption: `unifiedDocSync` runs its resize push-physics synthesization only when `resizeFrameEffect` is present, not on `dragPreviewEffect`.** The plan says `unifiedDocSync` early-returns for preview effects. But `unifiedDocSync` also handles the band-resize push physics loop (editorState.ts:619–658) which fires on `resizeFrameEffect`. If a resize happens concurrently with a drag (multi-effect transaction), does the freeze apply to the entire transaction or only the preview effect? The plan doesn't address mixed-effect transactions. **How to verify:** grep for test cases that emit both `resizeFrameEffect` and a drag preview in the same dispatch. **Blocks Phase 1:** Yes — the freeze logic must handle this before implementing.

**Assumption: `framesField.update`'s docOffset re-derivation tail (editorState.ts:407–424) is safe to run on preview transactions.** After all effects process, `framesField.update` re-derives `gridRow` from `docOffset` for claiming frames (lines 413–424). If `dragPreviewEffect` only updates `gridRow`/`gridCol` and not `docOffset`, the tail pass will re-derive `gridRow` from the stale `docOffset` and undo the preview's position change. The plan doesn't address this. **How to verify:** trace what happens when `dragPreviewEffect` sets `gridRow = 5` but `docOffset` still maps to row 3. **Blocks Phase 1:** Yes.

**Assumption: `decideDropTarget`'s hit-test gets correct absolute frame coords during drag.** During drag, `framesRef.current` contains frames whose `gridRow` was updated by `dragPreviewEffect` but whose pixel `x`/`y` are derived from `gridRow * cellHeight`. If `dragPreviewEffect` updates `gridRow` but the pixel coords aren't re-derived (because `moveFrame` isn't called — only a direct gridRow update), `hitTestFrames` will use stale pixel coords. The plan says "rendering uses `gridRow * cellHeight` for visual position" but doesn't say the same about hit-testing. **How to verify:** check whether `hitTestFrames` uses `.x`/`.y` (pixel) or `.gridRow * cellSize`. It uses `.x`/`.y` (frame.ts:228–230). **Blocks Phase 1:** Yes.

**Assumption: the "7-8 of 13 failures" claim is accurate.** The plan asserts this in line 3 without citing which specific harness test IDs map to which rules. Line 35 lists test IDs (3594, 3631, etc.) but doesn't show which currently fail. **How to verify:** run `npx playwright test e2e/harness.spec.ts --reporter=line` and map failing test names to the plan's rule coverage. **Blocks Phase 1:** No — but the claim will be challenged in review and should be backed by evidence before implementation.

---

## 5. Simplification Opportunities

**1. Drop the `USE_FIGMA_DRAG` flag entirely. Do a single cutover.**  
The existing harness suite (131 tests) can validate the new path without a flag. Run the suite before merging. The flag adds two parallel code paths in `onMouseMove`/`onMouseUp`, both of which need maintaining for the flag's lifetime. Given the plan's own stated target of "delete old path within 2 weeks," the flag buys 2 weeks of parallel maintenance in exchange for minimal rollback value. The risk is better handled by a short-lived feature branch (which already exists as the worktree). **Save:** ~80 deleted lines happen on day 1, not day 15; no dual-path maintenance burden.

**2. Implement Rule 12 (auto-scroll) as a follow-up, not in this plan.**  
Auto-scroll is orthogonal to the drop decision architecture. It interacts with viewport coordinates, RAF timing, and scroll state — all concerns separate from the drag-freeze and decision function. The plan acknowledges this risk (line 68). Pulling it out keeps this plan focused on the drop-decision model. **Save:** ~50 lines, one risk surface, one entirely separate test concern. **Tradeoff:** auto-scroll ships later; users on tall docs experience the existing behavior during drag.

**3. Implement Rule 11 (multi-select bbox) as a parameter convention only, not as code.**  
The plan says "factor the bbox computation through a helper so the multi-select extension is mechanical." This is achievable by making `decideDropTarget` take a `draggedBbox: { gridRow, gridCol, gridW, gridH }` instead of a full `Frame` object. The caller constructs the bbox from a single frame's fields today, and from a union of selected frames' bboxes tomorrow. This is a 3-line change to the signature and a 2-line change at the call site. No helper needed, no multi-select code needed. **Save:** Avoids a helper that will sit unused until multi-select ships; the extension remains mechanical via the parameter type.

**4. Replace the `isDraggingField` StateField with a simple annotation check in `framesField.update`.**  
The plan proposes a new `isDraggingField` (or annotation-tracked approach) to gate `mergeOverlappingBands`. But `framesField.update` already receives the `Transaction` — it can check `tr.effects.some(e => e.is(dragPreviewEffect))` directly. No new StateField needed. **Save:** ~15 lines of StateField boilerplate in `editorState.ts`; one fewer concept in the state graph.

**5. Skip the blue inset drop indicator (Rule 9) for `move-within-parent` decisions AND empty-space drops, and render it only for `demote-into`.**  
The plan already says `promote-to-top-level` and `move-within-parent` show no indicator. The only meaningful indicator is the `demote-into` blue stroke. This is already the minimal implementation — but the plan's description of "recompute on every tick, modifier keys re-trigger the recompute" implies continuous raycast on every `mousemove`. Instead, compute the decision only when the cursor moves into a new frame (debounced by frame-id change), not on every pixel move. **Save:** CPU cycles on every mousemove during drag; same visual result since the indicator only changes when the resolved target frame changes.

---

## Summary

The core architecture (freeze mid-drag, pure drop-decision function, commit on mouseup) is right and should be protected. The three blocking issues before implementation starts: (a) `dragPreviewEffect` must not trigger the `gridRow` re-derivation tail in `framesField.update`, (b) `dragPreviewEffect` must also update pixel `x`/`y` or `hitTestFrames` will use stale coordinates, (c) the `unifiedDocSync` freeze must explicitly cover `relocateFrameEffect` synthesis, not just `allChanges`. None of these require rethinking the architecture — they're implementation details the plan underspecifies. Resolve them in the `dropDecision.ts` interface design before writing the first line of `editorState.ts`.
