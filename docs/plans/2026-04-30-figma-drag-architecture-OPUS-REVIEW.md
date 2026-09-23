# Plan review — Figma-style drag architecture (Opus, independent)

Read-only review of `docs/plans/2026-04-30-figma-drag-architecture.md` against the actual code on this branch (`harness_fixes`). Did not read the prior sonnet/codex reviews. All line numbers are file:line as of the audit.

## 1. What's good

**Rule 2 — reuse `moveFrameEffect`, change only the gating.** `moveFrame` (`src/frame.ts:265-278`) updates `gridRow` AND pixel `x/y` together, so `hitTestFrames` (`src/frame.ts:228-260`) keeps working mid-drag without a parallel "ghost coords" model. Reusing the existing effect is the smallest possible mechanism that delivers Figma's direct-manipulation feel; pretty much every alternative would need a second source of truth.

**Rule 4 — gate the `gridRow` re-derivation tail in `framesField`.** This is the non-obvious one. The tail at `src/editorState.ts:407-424` reads `tr.newDoc.lineAt(f.docOffset).number - 1` and overwrites `gridRow` when it differs. With the doc frozen by the `unifiedDocSync` early-return, that tail would silently undo every preview tick on a top-level claiming frame. Calling this out explicitly (and saying which symptom you'd see if it were missed) is exactly what a load-bearing-gate plan needs.

**Rule 11 — leave resize alone.** Resize gestures already use `addToHistory.of(isFirstDragStep)` (`src/DemoV2.tsx:644-647`) and they pass; the user-event annotation `dragRef.resizeHandle` is a clean way to keep them out of the new freeze path. Splitting the two state machines is the right call; mixing them was likely how mid-drag mutation creep started.

**Rule 5 — history grouping uses the proven first-tick / subsequent-tick pattern.** The plan does not invent a new history mechanism. Resize already groups its multi-tick gesture this way at `DemoV2.tsx:644-647` and at `DemoV2.tsx:695-698` for the move arm. One undo per gesture is a real UX win and the wiring is well-understood.

**Rule 19 — single cutover, no flag.** Two pipelines drifting is worse than a clean rewrite given that the harness is the safety net (131 passing tests verifiably exercise the surrounding doc/serialization paths). I would normally argue for a flag, but here the diff is genuinely localized (one filter + two field guards) and the rollback is `git checkout main`.

## 2. Pushback (ordered by blast radius)

### 2.1 Top-level move-within-parent doesn't actually rotate the doc

**What plan says.** Rule 6: "On mouseup ... the drop transaction does NOT re-emit a movement effect, because preview ticks already moved the frame to its final position. The drop transaction emits ONLY the structural change required by the decision: nothing for `move-within-parent`." Rule 10 forbids storing `originalGridRow` so that no "delta from origin to final" is ever computed.

**Why this is a problem.** Trace a top-level band dragged down 5 rows:

1. Preview ticks: `moveFrameEffect` → `moveFrame` updates `gridRow += 1` each tick. `unifiedDocSync` early-returns → `docOffset` is **not** advanced. After 5 ticks: `gridRow = 10`, `docOffset` still points at the line that was at `gridRow = 5`.
2. Drop on the original parent (no demote/promote) → `move-within-parent` → "structurally a no-op aside from closing the history group."
3. The drop transaction has no `drag.preview` annotation, so the `framesField.update` `gridRow` tail at `editorState.ts:413-424` runs in full: `tr.newDoc.lineAt(f.docOffset).number - 1` returns 5 (the docOffset never moved). It writes `gridRow = 5` back over the preview's `gridRow = 10`. Net visual change: zero.
4. Even if you also gate the tail on the drop tx, `serializeUnified` (`src/serializeUnified.ts:38-49`) reads `gridRow` directly to decide what line gets the wireframe and walks `docLines` for prose. If `gridRow=10` but the doc still has the blank claim hole at line 5 and prose at line 10, the saved file has both: blanks at 5 (vacant) AND the box overlapped on prose at 10. That is the "drag: move box down, no ghosts" failure mode in a different shape.

The plan acknowledges the symptom in Risk 4 ("the wireframe's old claim hole stays where it was") but treats it as cosmetic ("intended Figma behavior"). It is not cosmetic — `serializeUnified` is keyed on `gridRow`, so the saved file is corrupt. And the autosave at `DemoV2.tsx:220-223` is on a 500ms debounce — any prose edit within 500ms before drag-start arms a timer that can fire mid-drag.

**Alternative.** Two viable fixes, both small:

(a) On drop with `move-within-parent`, dispatch a `relocateFrameEffect` (already defined at `editorState.ts:94`) plus the same doc-rotation `changes` that `unifiedDocSync` builds today at `editorState.ts:660-727`. This is pure code motion: take the rotation block out of the per-tick path and run it once at drop. Requires storing `originalDocOffset` (one number per drag) on `dragRef`, not the `originalGridRow` rule 10 forbids.

(b) Keep rule 10's no-anchor constraint but on drop dispatch a `moveFrameEffect` with `dRow = gridRow_now - lineAt(docOffset)_now` and **no preview annotation**. `unifiedDocSync` runs in full and rotates the doc by exactly the visual delta. The "computed delta" rule 10 disallows is computable from the current frozen state without a stored origin.

**What you save.** A whole class of doc-corruption regressions across the 9 currently-failing tests in `e2e/harness.spec.ts` that are pure within-parent vertical drags ("drag: move box down", "drag shared-horizontal box down", "prose order preserved when dragging wireframe down").

### 2.2 Child-in-band residual escalation has no drop-time analog

**What plan says.** File table for `DemoV2.tsx`: "remove the residual-escalation branch entirely (band rotation no longer happens during drag)."

**Why this is a problem.** The current residual escalation at `DemoV2.tsx:670-693` is the ONLY path that translates "user dragged child past band edge" into "rotate the band's claim down." If you remove that branch and freeze `unifiedDocSync` mid-drag, a child dragged to the band's bottom wall now stops at the wall (clamp from 670-680) and there is no escalation event recorded anywhere. On drop, `decideDropTarget` returns either `move-within-parent` (no doc surgery) or `demote-into`/`promote-to-top-level` (which only handle re-parenting, not band rotation). The band's geometry never gets the rotation it needed.

This is structurally the same bug as 2.1 but for the nested case. The plan does not name it.

**Alternative.** Whatever the fix for 2.1 is, it must also handle the band-the-child-is-in. Options:

(a) On every preview tick where the child clamps against the band wall, accumulate a "pending band shift" counter on `dragRef`; on drop, dispatch one `moveFrameEffect` on the band (no preview annotation) so `unifiedDocSync` rotates it once.

(b) Reframe rule 6: `move-within-parent` is not a no-op — it dispatches a band-side `moveFrameEffect` carrying the (visual gridRow change relative to drag start) delta.

**What you save.** "dragging a rect up inside its band clamps at band top edge" and the cluster of band-rotation-on-overflow tests.

### 2.3 Plan claims to clear "the drag-related harness failures" but never enumerates which 13

**What plan says.** Headline (line 3): "Closes the drag-related harness failures — exact mapping to be confirmed at the start of Phase 1 against the current 131/13 harness baseline." Rule 16 lists test line numbers but doesn't say which fail today.

**Why this is a problem.** The current 13 failing tests (from the harness run I did just now) include cases that genuinely sit in the design described — "drag child to a different parent: child nests under new parent" (rule 7-8), "equal-size frames passed through each other do not nest" (rule 8 size-guard), "undo a drag-into-frame reparent restores original tree" (rule 5/12 history). But others — "Backspace merges line above wireframe, frame shifts up" — have nothing to do with drag at all and won't be touched. And the move-within-parent class (2.1) **gets worse**, not better, under this plan as written.

The risk-6 acknowledgment ("Phase 1 starts with running the harness once and mapping each red test ...") punts the verification to implementation time. That's fine for an estimate, but the plan should distinguish three categories before approval:
- **Tests this design provably fixes** (re-parent guard, history grouping, drag-start selection — last one is already done, see DEBUG_PLAN Fix 1).
- **Tests this design has no opinion about** (Backspace at column 0, resize-undo).
- **Tests where the design as written makes things worse** (vertical move-within-parent of a top-level band — this category is currently empty in the plan and shouldn't be).

**Alternative.** Spend 30 minutes mapping each of the 13 reds to one of those three buckets BEFORE Phase 1. If the third bucket is non-empty, address 2.1/2.2 first.

**What you save.** Discovering 2.1 mid-implementation, when `decideDropTarget` is already wired and the only escape is to reintroduce something that looks a lot like today's `unifiedDocSync` mid-drag path.

### 2.4 `frameInversion` snapshots every preview tick, deliberately

**What plan says.** Risk 7: "frameInversion snapshots every tick. Even though they're grouped into one undo step ... the inversion data still consumes memory proportional to drag duration. For typical drags (~30-50 ticks) this is fine."

**Why this might be a problem (but I'm flagging more than pushing back).** The plan deliberately does NOT gate `frameInversion` because it wants Cmd+Z to work. But on mousedown the current selection holds e.g. 50 frames (a deeply nested wireframe); each tick captures a fresh `restoreFramesEffect.of(tr.startState.field(framesField))` — that's a reference to an array but the children inside go through `.map(applyMove)` (`editorState.ts:175`) so each move tick clones the path. Roughly: per-tick cost is O(depth × siblings on the path) of fresh frame objects, retained until the history depth scrolls them off (default CodeMirror history is 100 events but each EVENT here is the whole drag, so it's 100 drag-gestures × 50 ticks × path-clone). This is plausibly fine, but there's no measurement and "typical drag is 30-50 ticks" is generous — autoscroll + a 5-second drag at 60fps is 300 ticks.

**Alternative.** A simpler model: gate `frameInversion` on the annotation, capture ONCE on the first preview tick, and again ONCE on the drop tick (which is `addToHistory.of(true)`, no preview annotation). Then the entire gesture is one snapshot pair. The plan dismisses this pattern but it's worth thinking about — the drop tx is the only one that needs an inversion since it's the boundary of the history group.

**What you save.** Memory bound + simpler reasoning about "what's in the inversion array at any moment."

### 2.5 Rule 8's leaf-to-leaf size guard differs from the current top-level guard

**What plan says.** Rule 8: "Default rule: nest only when `targetLeaf.gridW > draggedFrame.gridW && targetLeaf.gridH > draggedFrame.gridH`."

**Why this is a problem.** The current code at `DemoV2.tsx:752-756` uses `hitTopLevel` (the top-level ancestor of the hit, found via `framesRef.current.find(f => f.id === hit.id || hasDescendant(f, hit.id))`). With eager bands, `hitTopLevel` is **always a band**, and the band's gridW is `docWidthCols` (full doc width, e.g. 120) and gridH is `f.gridH`. So today's guard compares the dragged frame against the band, not the actual rect inside it. That's the "Reparent size-guard bypassed by eager-band wrapping" bug from `DEBUG_PLAN.md:25` — flagged as a known production bug, not yet fixed.

The new rule 8 leaf-to-leaf semantics is the right fix for this. But the plan is silent on what happens when:
- `targetLeaf` is a band's empty space (no rect under cursor) — `hitTestFrames` returns the band; band is `isBand=true`, `decideDropTarget` would need to either treat that as "no leaf" (fall through to promote) or use the band as the parent. Plan rule 8 says "When the leaf is a text-content frame, walk up to the nearest non-text container before applying the size guard" but says nothing about the band case.
- `targetLeaf` is the dragged frame's own descendant — already handled by "fall through" but worth being explicit.

**Alternative.** Spell out the table in the plan:

| `hitTestFrames` returns | Action |
|---|---|
| `null` | promote-to-top-level |
| dragged frame itself | fall through to promote-to-top-level (or move-within-parent if dragged was already top-level) |
| descendant of dragged | same — treat as no hit |
| isBand | promote-to-top-level (band is not a nest target) |
| text-content frame | walk up to nearest non-text container, apply size guard |
| rect/line | apply size guard, demote-into if larger |

**What you save.** One round of "wait, what does drop on band-empty-area do?" during implementation.

## 3. Consistency issues

- **Rule 1 vs Risk 4.** Rule 1: "Direct manipulation, not ghost overlay ... already does this visually; what's wrong today is that mutations to the live tree and doc leak into the gesture." Risk 4: "the wireframe's old claim hole ... stays where it was, while the wireframe slides to a new visual position." These describe the same thing but rule 1 calls it correct ("Gridpad already does this visually") and risk 4 calls it the intended behavior. Neither addresses what `serializeUnified` will produce if asked to render that state — see 2.1.

- **Rule 6 vs Rule 10 vs Rule 12.** Rule 6: drop tx for `move-within-parent` is "structurally a no-op aside from closing the history group." Rule 10: "we never compute 'delta from origin to final' explicitly" — so no doc-rotation delta. Rule 12: "Escape ... dispatches one transaction that triggers CodeMirror's `undo()` command, collapsing the entire preview history group." For undo to revert the visual move, the preview ticks must be in history (they are, per rule 5). But for the FORWARD path (rule 6 drop), if the drop tx really is a no-op and the gridRow tail at `editorState.ts:407-424` is NOT gated on the drop tx, see 2.1 — the gridRow gets stomped back. Rule 6, 10, 12 are individually consistent but jointly imply a doc-frame mismatch the plan doesn't resolve.

- **Files table for `DemoV2.tsx` says ~50 added, ~80 deleted, net -30.** The current onMouseMove move-arm at `DemoV2.tsx:649-703` is ~55 lines including the residual-escalation branch. Removing residual escalation entirely + adding a single `moveFrameEffect` dispatch saves maybe 30 lines. Adding the Escape keydown listener is 8-10 lines. The "originalParentId" capture at mousedown is 2 lines. `decideDropTarget` integration in onMouseUp is 15-20 lines. Net is closer to -10 than -30. Minor, but if you're scope-tracking this is optimistic.

- **Rule 13 says `findFrameById` will be exported from `editorState.ts`. The Files table for `editorState.ts` says "Export `findFrameById`."** Consistent — good. But `editorState.ts` already has `findFrameInList` at `editorState.ts:113-120` which differs from `findFrameById` at `DemoV2.tsx:385-392` only in returning the absolute pixel position alongside the frame. Two near-identical helpers in one file is a smell. Pick one (the `editorState.ts` version is less useful for `dropDecision`, the `DemoV2.tsx` version is what you'd want — but rename it `findFrameWithAbsPos` to differentiate, and consider deleting `findFrameInList` if no longer used outside `editorState.ts` itself).

- **Files table claims `e2e/harness.spec.ts` adds 1 test (~25 lines), but Rule 16 lists 10 existing tests as "integration tests" that map to unit-test rows.** Are those existing tests staying? Being rewritten? Just being re-pointed at the new code path? The plan should say "no changes to existing harness tests other than expecting them to pass."

## 4. Unanswered questions

1. **Does autosave fire mid-drag?** Assumption: 500ms debounce + ticks not calling `scheduleAutosave` ⇒ no. Reality: any prose edit in the 500ms window before drag-start arms a timer that fires mid-drag. `saveToHandle` (`DemoV2.tsx:208-218`) calls `serializeUnified(getDoc(state), getFrames(state))` — both sides are mid-drag state. **How to verify:** unit test that creates a state with a pending autosave timer, dispatches a preview tick, advances time by 500ms, and asserts `serializeUnified` output is byte-identical to the pre-drag file. **Blocks Phase 1** if it fails.

2. **What's the redo story for a drag that changed parents?** Rule 5: "Cmd+Shift+Z → drag re-applied." For `demote-into`, the drop tx contains `reparentFrameEffect` with no preview annotation; `frameInversion` snapshots the pre-drop frames as a single inversion. But the preview ticks ALSO each emitted a `restoreFramesEffect` inversion. On redo, CodeMirror replays the forward effects — does it replay all 30 preview ticks, or only the drop tx? CodeMirror's history-grouping concerns isEvent grouping, not effect collapsing — I believe redo replays everything in the group. **How to verify:** unit test that does drag-then-undo-then-redo and confirms the post-redo tree matches post-drag (especially that `gridRow` is consistent with `docOffset`). **Blocks Phase 1.**

3. **Does the drop tx on `move-within-parent` need to dispatch ANY effect?** The plan says no but the framesField gridRow tail will run. If the tail rewrites `gridRow` back to the docOffset-derived value, the whole drag is undone visually. **How to verify:** see 2.1's test plan. Run it BEFORE writing `decideDropTarget`. **Blocks Phase 1.**

4. **Mid-drag, does `recomputeWireframeBounds` (`editorState.ts:1654-1699`) run?** It's called at the end of every transaction (line 426-428) when `result !== frames`. The plan gates `mergeOverlappingBands` and the `gridRow` tail but doesn't mention this one. `recomputeWireframeBounds` walks the tree and rebases child coords if the wireframe bbox changed — it could legitimately re-rebase a child mid-drag, scrambling the dragged child's preview position. **How to verify:** check whether a drag tick on a CHILD inside a wireframe inside a band triggers a wireframe bbox change. If yes, gate this too. **Blocks Phase 1** for child drags.

5. **Does the rule-15 doc-byte-identical assertion cover the band-push-physics path at `editorState.ts:619-658`?** That path runs synchronously inside `unifiedDocSync` based on `tr.effects` containing a `resizeFrameEffect`. Since drag preview ticks emit `moveFrameEffect`, not resize, push physics won't engage. But the early-return must come BEFORE the band-push loop or the loop runs against `startFrames`. **How to verify:** the early return is at the top of the filter. Make sure the implementation puts it at line 603, not after the push-physics loop at 619. **Blocks Phase 1** if mis-ordered.

6. **What if the user holds escape during drag (rule 12)?** "dispatches one transaction that triggers CodeMirror's `undo()` command." The current preview group is open (only firstTick had `addToHistory.of(true)`). Calling `undo()` mid-group — does CodeMirror close the group first, then undo it? Or does it leave the group open and undo confuses subsequent ticks? **How to verify:** read CodeMirror history docs and write a vitest. **Can defer to Phase 2** — Escape is rule-12 nice-to-have, not in the failing harness tests.

## 5. Simplification opportunities

1. **Cut rule 12 (Escape cancels drag) from Phase 1.** No harness test exercises it. The pattern works in principle but adds a keydown listener and an interaction with the open history group (Q6 above). Defer to Phase 2; saves ~15 lines of DemoV2 + test surface. Tradeoff: users who start a drag and want out have to drag back to origin or Cmd+Z after release. Acceptable.

2. **Cut rule 8's text-label walk-up from Phase 1.** The plan says "When the leaf is a text-content frame, walk up to the nearest non-text container before applying the size guard." The new harness test for it ("drop-onto-text-label demotes into wrapping rect") is the ONLY new test. Drop the walk-up; treat text-content leaves as "fall through" (no nest). Add the harness test as a Phase 2 item. Saves a branch in `decideDropTarget` and the new test. Tradeoff: drop-on-text-label is a no-op until Phase 2; users learn to drop on the rect itself. Acceptable.

3. **Don't export `findFrameById` from `editorState.ts`. Inline a 7-line recursive helper inside `dropDecision.ts` instead.** Plan rule 13 considers both options and picks export-from-editorState. The export creates a near-duplicate of `findFrameInList` (`editorState.ts:113-120`). Inlining keeps `dropDecision.ts` self-contained, avoids the duplicate-helper smell, and saves the 5-line export shuffle. Tradeoff: 7 lines of duplication. Worth it.

4. **Drop the Phase 1 unit-test matrix down to ~6 cases.** Rule 16 promises "~20 cases" in `dropDecision.test.ts`. Six covers the truth table: top-level dragged × {empty drop, larger-rect drop, equal-size drop} × {original parent, different parent}. The other 14 are mostly redundant axes (cursor-on-text-label can be one case, cursor-on-band-empty can be one case). Tradeoff: less coverage. Worth it because (a) the harness already exercises the integration paths and (b) `decideDropTarget` is pure — debugging a failing harness test back to a missed unit case is fast.

5. **Skip the `e2e/harness.spec.ts` new test ("drop-onto-text-label demotes into wrapping rect").** Combined with simplification 2, this test is for a Phase 2 feature. Save the harness time. The 13 currently-failing tests are the bar to clear; adding a new test before Phase 1 ships dilutes that bar.

---

## Summary

The core mechanism — annotation gates `unifiedDocSync` + `mergeOverlappingBands` + `gridRow` tail, preview ticks reuse `moveFrameEffect`, history grouping via `addToHistory.of(isFirstDragStep)` — is sound and well-anchored to the actual code. The big concern (2.1, 2.2) is that the plan handles re-parenting on drop but does NOT handle within-parent vertical drags, and `serializeUnified` keys on `gridRow` directly so a frozen-doc-with-moved-gridRow state is corrupt at autosave time. Fix 2.1 before writing `decideDropTarget`; everything else is tractable.
