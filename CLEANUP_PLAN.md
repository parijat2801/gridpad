# Gridpad Cleanup Plan

**Constraint:** Behavior-preserving only. No semantic changes. Every action either deletes provably unreferenced code or is a pure file-move refactor.

**Sources:**
- `knip` (mechanical dead-export scan, ground truth)
- Gemini full-repo audit (semantic suggestions, several falsified by verification)
- Hand-grep of importers per file

**Status legend:**
- ✅ **Verified safe** — confirmed no production code path depends on this
- ⚠️ **Risk** — claim from Gemini that **failed** verification; do NOT do
- 🟡 **Behavioral, deferred** — would change runtime; out of scope per "no behavior change"
- 🔵 **Pure refactor** — no behavior change but high churn; defer unless you want it

---

## Tier 1 — Safe deletions (zero behavior risk)

These are mechanically dead. Total: **~63 LOC of code + 4 unused type declarations + 1 unused file**.

### 1.1  Delete unused exports flagged by knip

| File | Symbols | Action |
|---|---|---|
| `src/autoLayout.ts` | `mergeAdjacentTexts` | Delete export + function body if no internal use |
| `src/frame.ts` | `framesToObstacles`, `snapToGrid` | Delete export + function body if no internal use |
| `e2e/test-utils.ts` | `WIRE_CHARS`, `getCharDims`, `screenshot`, `pixelDiff`, `findGhosts`, `computeFrameGridBboxes`, `findProseFrameOverlaps`, `getScrollState`, `toViewport`, `verifyFramesRendered`, `verifyProseIntegrity`, `countSelectionPixels`, `SIDE_BY_SIDE`, `FORM`, `SHARED_VERTICAL`, `THREE_IN_ROW`, `ASYMMETRIC_SHARED`, `GRID_3X2`, `DASHES_NOT_WIREFRAME`, `EMOJI` | Delete unused exports/constants |

For each: verify no internal-file usage (knip only flags unused *exports*, the function may be called within its own module). If unused even internally, delete the body too.

### 1.2  Delete unused type-only exports flagged by knip

| File | Types |
|---|---|
| `src/cursorFind.ts` | `CursorLineResult` (only the export, type stays internal if used) |
| `src/frame.ts` | `AlignAnchor`, `VAlignAnchor`, `FrameContent`, `Obstacle` |
| `src/layers.ts` | `RectStyle`, `LayerType` |
| `src/proseCursor.ts` | `CursorPos` |
| `src/reflowLayout.ts` | `ReflowResult` |
| `src/scanner.ts` | `ScannedLine`, `ScannedText` |
| `src/sparseRows.ts` | `SparseRow` |

Drop the `export` keyword (or delete the alias) per type. Verify no cross-file consumer actually imports the type — knip is reliable but check.

### 1.3  Delete `src/file-system.d.ts`

Knip flags as unused. Confirm no `<reference>` directive or tsconfig `include` depends on it before deletion.

### 1.4  Delete `findWireframeSections` from `e2e/harness.spec.ts`

Lines 182–195. Marked `@deprecated — no longer used`. Verified zero callers. **14 LOC.**

### 1.5  Delete root-level scratch files

| File | LOC | Note |
|---|---|---|
| `test-doc.md` | 46 | tracked, modified |
| `test-roundtrip.md` | 21 | tracked, modified |
| `test-roundtrip-full.md` | 104 | untracked |
| `111.md` | 46 | untracked |
| `.test-snapshot.md` | 104 | untracked |
| `test-roundtrip.sh` | 81 | untracked |
| `SCRATCHPAD-debug.md` | 216 | confirm with user — may be intentional notes |

**Total: ~618 LOC of repo-root markdown.** Move to `.gitignore`'d scratch dir or delete. Confirm `SCRATCHPAD-debug.md` first.

**Also confirm:** `e2e/artifacts/*` are committed binary snapshots (PNGs) and fixture markdown. The diff shows ~26 files modified. Decide whether to commit the regenerated artifacts or `git restore` them.

---

## Tier 2 — Reject these (Gemini was wrong)

I verified each before flagging.

### 2.1 ⚠️ Do **NOT** delete `src/proseCursor.ts` / `src/proseCursor.test.ts`

**Gemini claimed:** "completely superseded, only imported by tests comparing old behavior."

**Reality:** `editorState.test.ts:748–828` runs an *intentional equivalence suite* — it imports `insertChar`/`deleteChar` from `proseCursor` to validate `proseInsert`/`proseDeleteBefore` against a simpler reference oracle. `harness.test.ts:20` also imports them. Deleting `proseCursor.ts` would remove the reference these tests check against, weakening the safety net even though no production code calls it.

**Recommendation:** keep. If you ever delete `proseCursor.ts`, also delete the equivalence describe block — but only if you accept the loss of oracle coverage.

### 2.2 ⚠️ Do **NOT** delete `compositeLayers` / `parseKey` / `buildLayersFromScan` / `src/layers.ts`

**Gemini claimed:** orphaned by the unified-document migration.

**Reality:** `src/frame.ts:5,312` actively imports `regenerateCells`, `buildLineCells`, **and `buildLayersFromScan`** — `framesFromScan` calls `buildLayersFromScan(scanResult)` to construct frames. `layers.ts` is on the production path. `compositeLayers` and `parseKey` are used in `harness.test.ts` and `layers.test.ts`. Deleting any of these would break the build.

**Recommendation:** keep. The "spatial doc → unified document" migration may have been *designed* to deprecate this module, but the refactor is incomplete. Removing it now is a behavior change, not cleanup.

### 2.3 ⚠️ Do **NOT** delete `src/diagnostic.test.ts` wholesale

**Gemini claimed:** "1147 LOC of pure bloat, e2e covers it."

**Reality:** Two `describe.skip`/`it.skip` blocks (lines 302, 749) plus active regression tests across 8 categories of bugs (ghosts, frame-count, prose-edit, complex fixtures, default-text drag, snapshot coverage, plus 3 TDD describes). The `.skip` blocks are dead but the rest is active.

**Recommendation:** Tier-1-style clean — delete only the two `.skip` blocks (~80 LOC) and keep the rest. **Or** confirm with team that e2e truly covers each describe before deleting the file.

---

## Tier 3 — Behavioral changes, deferred (out of scope)

These would change runtime behavior even if tests still pass. **Not in this cleanup pass** because you said no behavior change.

### 3.1 🟡 Merge `scanToFrames.ts` into `scanner.ts`

`scanToFrames.ts` is 87 LOC and 6 importers (1 production, 5 tests). Trivially mergeable, but it's an API-surface change; downstream importers need updates. Defer until you do a planned API consolidation.

### 3.2 🟡 Move `proseCursorFromClick` from `DemoV2.tsx` to `cursorFind.ts`

Reasonable consolidation, but it pulls coordinate-mapping math into a different module — touches the runtime code path. Defer.

### 3.3 🟡 Consolidate bbox math (`snapshotFrameBboxes` ↔ `framesToObstacles`)

Possibly the same loop in two places. Verifying equivalence requires reading both functions and proving identical output. Defer.

---

## Tier 4 — Pure file-split refactors (optional)

These violate the file-size rule (≤300 lines per CLAUDE.md) but are **pure moves** — no logic change. Each is high-churn and low-immediate-value. Recommend deferring unless you specifically want the file-size hygiene.

| File | LOC | Proposed splits | Risk |
|---|---|---|---|
| `src/DemoV2.tsx` | 1155 | `useEditorInteractions.ts` (handlers), `canvasRenderer.ts` (paint), `fileIO.ts` (open/save) | High (many call sites, test surface) |
| `src/editorState.ts` | 634 | `proseOperations.ts`, `frameOperations.ts` | Med |
| `src/scanner.ts` | 534 | `rectStyle.ts`, `scannerTrace.ts` | Med |
| `src/frame.ts` | 486 | `hitTest.ts` | Low |
| `src/gridSerialize.ts` | 403 | `junctionRepair.ts` | Low |
| Test files | 949–1228 | Split by `describe` block | Low |

If you tackle these, do **one file at a time, one commit per split**, run full vitest + e2e between each. No other changes in those commits.

---

## Ranked execution list (what to do first)

Behavior-preserving only:

1. **[~30 LOC, ~0 risk]** Delete unused value exports (Tier 1.1)
2. **[~10 LOC, ~0 risk]** Delete unused type exports (Tier 1.2)
3. **[~5 LOC, ~0 risk]** Delete `src/file-system.d.ts` (Tier 1.3)
4. **[14 LOC, ~0 risk]** Delete `findWireframeSections` (Tier 1.4)
5. **[~80 LOC, ~0 risk]** Delete `.skip` blocks in `diagnostic.test.ts` (302, 749)
6. **[~600 LOC, low risk]** Delete root scratch files (Tier 1.5) — confirm `SCRATCHPAD-debug.md` first
7. **[N/A]** Decide whether to commit or `git restore` modified `e2e/artifacts/*`

**Estimated immediately-deletable LOC: ~140 in source + ~600 in repo-root scratch = ~740 LOC.**

That's ~7% of `src/` for zero behavior change — modest but real, and entirely safe.

---

## What I'd ignore

- The "unified document supersedes layers/spatial doc" memory note implies a larger architectural cleanup, but `frame.ts` still imports from `layers.ts`. That migration is *incomplete*, not *finished*. Cleaning it up is a feature-level refactor, not a hygiene pass.
- File-size violations: real, but splitting them is high-churn for low value if you're going to keep iterating on the architecture anyway. Wait until the design is stable.

---

## Open questions for the architect

1. `SCRATCHPAD-debug.md` (216 LOC at root) — keep, move, or delete?
2. The 26 modified `e2e/artifacts/*` files in your working tree — commit (snapshots updated) or `git restore` (regenerate later)?
3. Equivalence tests at `editorState.test.ts:748–828` — keep `proseCursor.ts` as oracle, or delete both?
4. Is the layers→frames migration meant to complete? If yes, that's a separate planning task, not cleanup.
