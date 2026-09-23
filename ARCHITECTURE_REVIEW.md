# Architecture Review — Gridpad

**Reviewer:** myself, after reading `DemoV2.tsx`, `editorState.ts`, `frame.ts`, `frameRenderer.ts`, `autoLayout.ts`, `scanToFrames.ts`, and the import graph.

**Lens:** what makes this codebase hard to edit and work with — not "is the code idiomatic," but "where does change-friction live?"

---

## Architecture map

```
                          ┌──────────────────────────────────────┐
                          │        .md FILE on disk              │
                          └──────────────────┬───────────────────┘
                                             │  (open / autosave)
                                             ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                         DemoV2.tsx (1155 LOC)                             │
│                                                                           │
│  ┌──── REFS (18 of them) ─────────────────────────────────────────────┐   │
│  │  AUTHORITATIVE      DERIVED (shadow ⚠)    IMPERATIVE SCRATCH       │   │
│  │  stateRef           framesRef             dragRef                  │   │
│  │  cwRef / chRef      proseRef              drawPreviewRef           │   │
│  │  sizeRef            textEditRef           textPlacementRef         │   │
│  │  fileHandleRef      proseCursorRef        lastClickRef             │   │
│  │  activeToolRef                            linesRef                 │   │
│  │                                           preparedRef              │   │
│  │                                           originalGridRef          │   │
│  │                                           frameBboxSnapshotRef     │   │
│  │                                           autosaveTimerRef         │   │
│  │                                           blinkRef                 │   │
│  └────────────────────────────────────────────────────────────────────┘   │
│                                                                           │
│  ┌─ paint() ──┐  ┌─ doLayout() ─┐  ┌─ onMouseDown/Move/Up ─┐              │
│  │ (90 LOC)   │  │ reflow text  │  │   drag, resize, draw  │              │
│  └─────┬──────┘  └──────┬───────┘  └───────────┬───────────┘              │
│        │                │                      │                          │
│  ┌─ onKeyDown (350-line mega-handler ⚠) ─────────────────────────┐        │
│  │ Cmd-shortcuts │ text-place │ frame-text-edit │ prose-cursor    │        │
│  │   ↳ undo/redo, save/open, alignment, mode dispatch, z-order   │        │
│  └────────────────────────┬──────────────────────────────────────┘        │
│                           │                                               │
└───────────────────────────┼───────────────────────────────────────────────┘
                            │ (read state, dispatch effects)
                            ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                    editorState.ts — single CM EditorState                 │
│                                                                           │
│   StateFields:    framesField   selectedIdField   textEditField           │
│                   proseSegmentMapField   originalProseSegmentsField       │
│                   + CM doc (prose text) + history()                       │
│                                                                           │
│   StateEffects:   moveFrame, resizeFrame, addFrame, deleteFrame,          │
│                   setZ, editTextFrame, setTextAlign,                      │
│                   selectFrame, setTextEdit, clearDirty, ...               │
│                                                                           │
│   ┌─ framesField.update() — 115-line if-else mega-reducer ⚠ ─────┐        │
│   │   8 effect branches, each walks the frame tree by id         │        │
│   │   restore | move | resize | add | delete | setZ | editText   │        │
│   │   | setTextAlign | clearDirty                                │        │
│   └──────────────────────────────────────────────────────────────┘        │
│                                                                           │
│   invertedEffects → free undo/redo for all frame mutations                │
└───────────────────────┬───────────────────────────────────────────────────┘
                        │
       ┌────────────────┴────────────────┐
       │                                 │
       ▼                                 ▼
┌──────────────────┐             ┌──────────────────────────┐
│   frame.ts       │             │   gridSerialize.ts       │
│   (486 LOC) ⚠    │             │   Frame[] + prose →      │
│                  │             │   .md (two-pass)         │
│ Two unrelated    │             │   reads grid coords      │
│ halves:          │             │   directly (no rounding) │
│                  │             └──────────────────────────┘
│ A. MODEL         │
│   Frame type     │             ┌──────────────────────────┐
│   create*Frame   │             │   frameRenderer.ts       │
│   moveFrame      │             │   draws frame.cells →    │
│   resizeFrame    │             │   single HTML5 Canvas    │
│   hitTestFrames  │             └──────────────────────────┘
│                  │
│ B. PIPELINE ⚠    │             ┌──────────────────────────┐
│   framesFromScan │             │   reflowLayout.ts        │
│   groupIntoCont* │             │   Pretext: prose flow    │
│   (belongs in    │             │   around frame obstacles │
│    scanToFrames) │             └──────────────────────────┘
└────────┬─────────┘
         │ uses
         ▼
┌──────────────────────────────────────────┐
│   layers.ts (323 LOC) ⚠ — superseded?    │
│                                          │
│   buildLayersFromScan ──used by──→ frame │
│   regenerateCells     ──used by──→ frame │
│   buildLineCells      ──used by──→ frame │
│   compositeLayers     ──tests only──→ ☠  │
│                                          │
│   Layer type lives ~5 LOC inside         │
│   framesFromScan, then thrown away       │
└────────┬─────────────────────────────────┘
         │
         ▼
┌──────────────────┐    ┌──────────────────┐    ┌──────────────────┐
│  scanner.ts      │    │  scanToFrames.ts │    │  proseSegments   │
│  (534 LOC)       │    │  (87 LOC)        │    │  extract prose   │
│  ASCII →         │───→│  thin orchestr.  │───→│  from scanner    │
│  ScanResult      │    │  ~6 importers    │    │  output          │
└──────────────────┘    └──────────────────┘    └──────────────────┘

⚠ = friction point covered in this review
```

**Reading the diagram:** the data flow (top-to-bottom) is fine. The friction is in the **boxes marked ⚠** — DemoV2's ref proliferation, the keydown mega-handler, the `framesField.update` mega-reducer, `frame.ts` doing two jobs, and the layers→frames migration intermediate.

---

## TL;DR

The architecture is **mostly right** — single CodeMirror EditorState as the source of truth, frames as canonical, grid coords as canonical, parse-once-then-mutate. The pain isn't the architecture; it's the **execution at three friction points**:

1. **`framesRef.current` shadow state** in DemoV2 — the EditorState has `framesField`, but DemoV2 also keeps `framesRef.current` and writes to both after every mutation. This is the single biggest source of "easy to break, hard to find" bugs in the codebase.
2. **40+ refs in DemoV2** — `useRef` is a pragmatic React-vs-imperative-canvas bridge, but the count crossed the line into "you can't tell what state matters." The ref names also don't tell you which are derived vs. authoritative.
3. **The `keydown` mega-handler (~350 lines)** — one `useEffect`, one closure, six modes (text-placement, frame-text-edit, prose-cursor, global, z-order, tool-toggle). Each mode is fine; the dispatch lives nowhere.

Plus minor ones: the layers→frames migration intermediate (covered separately), the pixel/grid duplication on `Frame`, and `frame.ts` doing two unrelated things (creation/mutation vs. scan-to-frames pipeline).

None of these require a rewrite. All can be addressed incrementally without changing behavior.

---

## 1. The `framesRef` shadow-state problem

**What I see:**

```ts
// in editorState.ts
const framesField = StateField.define<Frame[]>(...)
export function getFrames(state) { return state.field(framesField); }

// in DemoV2.tsx
const framesRef = useRef<Frame[]>([]);

// every mutation looks like this:
stateRef.current = applyMoveFrame(...);
framesRef.current = getFrames(stateRef.current);  // ← keep them in sync
```

This pattern repeats **~30 times** across DemoV2.tsx. The CM EditorState is the source of truth, and `framesRef` is a manually-maintained mirror. Whenever someone forgets the second line, frames silently desync from state.

**Why it exists:** `paint()` is called from anywhere (mouse handlers, key handlers, scroll, blink interval) and reads `framesRef.current` — pulling from `stateRef.current.field(framesField)` on every paint would be fine, but the pattern got established early and never got revisited.

**Why it matters for editability:** when you add a new mutation, you need to remember to call `framesRef.current = getFrames(...)` *every single time*. The compiler can't catch missing syncs. Tests don't catch them either (they go through state directly). This is the kind of thing that bites in week-2 of a feature, not in CI.

**Fix (behavior-preserving):**

Replace `framesRef.current` reads inside `paint()` and helpers with a single getter:

```ts
const frames = () => getFrames(stateRef.current);
```

Then delete `framesRef` entirely. Same for `proseRef.current` (which is `getDoc(stateRef.current)`) and `textEditRef.current` (which is `getTextEdit(stateRef.current)`). All three are derived from the EditorState — they shouldn't exist as refs.

**LOC saved:** ~30–50 (the sync lines disappear).
**Friction removed:** much larger than the LOC suggests. New mutations stop having a "did I forget to sync?" failure mode.

**Risk:** zero — it's the same data, just read-on-demand instead of cached. CM EditorState reads are O(1) for `state.field(...)`, the cost is the same as a ref read.

---

## 2. The keydown mega-handler

**What I see:** one `useEffect` (lines 778–1129) registers a single `keydown` listener that dispatches across six modes:

- Cmd/Ctrl shortcuts (undo, redo, open, save, save-as)
- Text-placement mode (`textPlacementRef.current`)
- Frame-text-edit mode (`textEditRef.current`)
- Alignment shortcuts (Cmd-L, Cmd-E, Cmd-R, Cmd-Shift-T/M/B)
- Prose-cursor mode (`proseCursorRef.current`)
- Global no-cursor mode (Escape, Delete, [, ], V/R/L/T)

Each branch is straightforward in isolation. Together they're a 350-line `if`/`return` ladder where mode precedence is implicit in the order of `if` statements. It's the longest single function in the codebase.

**Why it matters:** if you want to add a shortcut you have to read the whole ladder to know which mode owns it, and changing precedence (say, "Escape should always cancel text-placement first") means moving an `if` block — which silently changes behavior for the modes it skipped past.

**Fix (behavior-preserving):**

Extract the mode dispatch into a flat table:

```ts
function handleKey(e: KeyboardEvent, ctx: KeyContext) {
  if (handleCmdShortcuts(e, ctx)) return;
  if (textPlacementMode(ctx) && handleTextPlacement(e, ctx)) return;
  if (textEditMode(ctx) && handleTextEdit(e, ctx)) return;
  if (proseCursorMode(ctx) && handleProseCursor(e, ctx)) return;
  handleGlobal(e, ctx);
}
```

Each handler returns `true` if it consumed the event. Each lives in its own function (~30–60 lines). Dispatch precedence becomes a one-liner you can read and change without scrolling.

This **does not** require new files. All five handlers can live at the top of `DemoV2.tsx` as plain functions. The current `useEffect` body shrinks to ~10 lines.

**LOC saved:** maybe 20 (some boilerplate around the early-return pattern). Not the point.
**Friction removed:** large — adding shortcuts becomes a 5-line change, not a "find the right insertion point in the 350-line ladder."

**Risk:** medium — easy to introduce ordering bugs during the move. Do this with a snapshot test (or e2e regression run) before/after.

---

## 3. Refs as a state model that grew up

DemoV2 has **18 refs** (counted from grepping `useRef` calls). They cluster into three categories:

| Category | Examples | Purpose |
|---|---|---|
| Authoritative (source of truth) | `stateRef`, `cwRef`, `chRef`, `sizeRef`, `fileHandleRef` | The thing itself |
| Derived from `stateRef` | `framesRef`, `proseRef`, `textEditRef`, `proseCursorRef` | Cached read of state |
| Imperative scratch | `dragRef`, `drawPreviewRef`, `textPlacementRef`, `lastClickRef`, `linesRef`, `preparedRef`, `originalGridRef`, `frameBboxSnapshotRef`, `autosaveTimerRef`, `blinkRef`, `activeToolRef` | Imperative-canvas plumbing |

**The problem:** they're all spelled the same — `xxxRef.current` — so reading the code you can't tell which ones are *authoritative* vs. *derived* vs. *transient interaction state*. A reviewer has to remember the role of each.

**Fix (behavior-preserving):**

- **Eliminate the derived refs entirely** (covered in #1 above).
- **Group the imperative scratch state into one ref**: `interactionRef.current = { drag, drawPreview, textPlacement, lastClick }` — these are all temporary "what is the user doing right now" state and they're naturally exclusive.
- **Keep authoritative refs as-is**, but rename `cwRef`/`chRef` to `charWidthRef`/`charHeightRef` so the role reads at the call site.

**LOC saved:** small — ~10 LOC.
**Friction removed:** moderate. Reading DemoV2 stops requiring you to mentally tag each ref by role.

**Risk:** low (mechanical) for the rename. Medium for the consolidation — bundling `dragRef` and `drawPreviewRef` could create new bugs if some code path assumes they're independent. Verify with e2e.

---

## 4. `Frame` carries pixel AND grid coords as parallel state

`Frame` has both `{x, y, w, h}` (pixels) and `{gridRow, gridCol, gridW, gridH}` (grid). CLAUDE.md is explicit that **grid is canonical and pixels are derived**. But the type stores both, and every mutation has to keep them in lockstep.

Look at `moveFrame` (frame.ts:221):

```ts
return {
  ...frame,
  gridRow,
  gridCol,
  x: gridCol * delta.charWidth,   // ← derived, but stored
  y: gridRow * delta.charHeight,  // ← derived, but stored
};
```

And `resizeFrame` does the same for `w/h`. And `framesFromScan` does it for everything. And `groupIntoContainers` rebases both. And `reparentChildren` rebases both.

**Why this matters:** if you ever update grid without updating pixels (or vice versa), you get a desync that produces a *visual* bug (frame renders at wrong position) or a *serialization* bug (frame saves at wrong row) that's nearly impossible to track from the symptom back to the missing assignment.

**Fix (behavior-preserving):** the cleanest version is "frames store grid only; pixels are computed on read":

```ts
interface Frame {
  gridRow: number; gridCol: number; gridW: number; gridH: number;
  // ...everything else
}

function pixelBox(f: Frame, cw: number, ch: number) {
  return { x: f.gridCol * cw, y: f.gridRow * ch, w: f.gridW * cw, h: f.gridH * ch };
}
```

This is a **medium refactor** — every reader of `frame.x/y/w/h` becomes `pixelBox(frame, cw, ch).x` or similar. Lots of mechanical churn, no behavior change. Probably 100+ call sites in DemoV2 + frameRenderer + frame.ts internally.

**Realistic compromise:** leave the dual storage but **add an invariant check** (`assertCoordsConsistent(frame)`) in dev mode at frame-construction sites. Catches the desync at the moment it happens, not three layers downstream. ~15 LOC, no behavior change.

**LOC saved:** ~0 either way (the conversion is the same code in different places).
**Friction removed:** large for the full version, moderate for the assertion version.
**Risk:** medium for full, near-zero for assertion.

**Recommendation:** add the assertion now, plan the full refactor for "the next time we touch coordinate math heavily."

---

## 5. `frame.ts` is two files pretending to be one

`frame.ts` (486 LOC) does two unrelated things:

| Responsibility | Functions |
|---|---|
| **Frame model** — type, constructors, mutators, hit-test | `Frame`, `FrameContent`, `createFrame`, `createRectFrame`, `createTextFrame`, `createLineFrame`, `moveFrame`, `resizeFrame`, `hitTestFrames`, `framesToObstacles`, `snapToGrid` |
| **Scan-to-frames pipeline** — convert scanner output to Frame tree | `framesFromScan` (35 LOC), `groupIntoContainers` (~90 LOC), the wire-text filter, the orphan-line filter |

The pipeline half is **conceptually** part of `scanToFrames.ts` but lives here because `framesFromScan` is exported separately. The pipeline calls `buildLayersFromScan` (across the layers→frames boundary), filters wire-text labels, removes orphan lines, and groups into containers.

**Friction:** when you're working on the model, you scroll past pipeline code. When you're working on the pipeline, you scroll past model code. The two halves rarely change together.

**Fix (behavior-preserving):**

Move `framesFromScan`, `groupIntoContainers`, and the wire-text/orphan-line filters into `scanToFrames.ts`. That file's whole job already is "scanner output → frames + prose," so this fits naturally. `frame.ts` shrinks to ~290 LOC and becomes the pure model.

**LOC saved:** 0 (pure move).
**Friction removed:** large — `frame.ts` becomes browseable, and the scan→frames pipeline lives in one place.
**Risk:** low. Just imports to update.

This is the single highest-value refactor in this list because the cost is tiny and the editability win is real every time you open `frame.ts`.

---

## 6. The `editorState.ts` `framesField.update` mega-reducer

The `update(frames, tr)` function in `framesField` (editorState.ts:89–202) is a **115-line if-else chain** dispatching on `StateEffect` type. It handles 8 effects: `restore`, `clearDirty`, `move`, `resize`, `add`, `delete`, `setZ`, `editText`, `setTextAlign`.

Each branch reimplements the same shape: walk the frame tree, find the target by id, transform it, mark it dirty.

**Friction:** when you add a new effect, you copy-paste a tree-walk. When you change "how dirtying works," you change it 8 times.

**Fix (behavior-preserving):**

Extract a small toolkit:

```ts
function transformFrameById(frames: Frame[], id: string, fn: (f: Frame) => Frame): Frame[];
function markDirty(frames: Frame[], id: string): Frame[];
```

(These mostly exist already as `markDirtyById`.) Then each effect branch becomes 3–5 lines:

```ts
} else if (e.is(moveFrameEffect)) {
  result = transformFrameById(result, e.value.id, f => moveFrame(f, e.value));
  result = markDirty(result, e.value.id);
}
```

The reducer drops to ~50 lines. Adding a new effect is a 5-line addition, not a copy-paste-tree-walk.

**LOC saved:** 30–50.
**Friction removed:** large — this is the file you edit when you add new frame operations.
**Risk:** medium (state correctness is critical here, do it under existing tests).

---

## 7. Things I considered and decided NOT to recommend

- **Splitting `DemoV2.tsx` into multiple files.** Conventional wisdom says yes (1155 LOC), but the file is essentially `(refs + paint + handlers + JSX)`, and chopping it produces a directory of files that *all* need to share refs. The `useRef`-based imperative model resists clean extraction. Better to fix #1, #2, #3 above first; the file will be ~700 LOC after, and the legibility wins from those changes are worth more than splitting it now.
- **Migrating off CodeMirror's StateField/StateEffect for frames.** It's verbose, but it gives you free undo/redo via `invertedEffects`. Replacing with zustand or a custom reducer means re-implementing history. Worth it only if the StateField API is materially blocking something — it isn't.
- **Splitting tests.** `editorState.test.ts` is 1228 lines. So is `diagnostic.test.ts`. They're long because they're thorough. Splitting by `describe` block is mechanical and zero-risk but doesn't improve editability — you'd just have 8 files instead of 1. Skip.

---

## 8. The full refactor priority list

In recommended order. Each is behavior-preserving.

| # | Change | LOC delta | Friction win | Risk | When |
|---|---|---|---|---|---|
| 1 | Move `framesFromScan` + `groupIntoContainers` from `frame.ts` to `scanToFrames.ts` | 0 (move) | **Large** | Low | Now |
| 2 | Delete `framesRef`/`proseRef`/`textEditRef`, read from `stateRef` directly | -30 to -50 | **Largest** | Low | Now |
| 3 | Add `assertCoordsConsistent(frame)` in dev | +15 | Medium | Near-zero | Now |
| 4 | Extract `transformFrameById` helper, simplify `framesField.update` | -30 to -50 | Large | Medium | Soon |
| 5 | Split keydown mega-handler into mode-specific handlers | ~0 | Large | Medium | Soon |
| 6 | Consolidate imperative-scratch refs into one `interactionRef` | -10 | Medium | Medium | When touching interactions |
| 7 | Finish layers→frames migration (separate plan, behavioral) | -700 to -900 | Large | Medium | Separate planning task |

**Recommended quick-wins for one afternoon:** #1, #2, #3. ~half a day, ~50 LOC out, the editability wins are immediate and cumulative. Everything else can wait until you're touching that area for another reason.

---

## 9. The honest answer on "is this codebase bloated?"

**Mostly no.** ~18K LOC for a markdown-editor-with-live-wireframes is not big. The repo *feels* bloated because:

1. **Two parallel implementations of the same concept** (layers + frames) make the import graph deceptively complex.
2. **DemoV2's 1155 LOC** is a single file you spend most of your time in, so the *experienced* surface is bigger than the *actual* surface.
3. **Test files at 1100+ LOC each** show up in directory listings and inflate the perception.

The architecture is reasonable. The execution has friction points that are individually small but additive. Fix the four highest-leverage ones (#1–#4) and the codebase will feel **markedly easier to work with** without changing a single user-visible behavior.
