# Continuation prompt for the next agent

Goal: get the gridpad harness from **139/6** to **144/0**.

## Where to start

1. Read `DEBUG_PLAN.md`. The "Current open failures" table near the top lists all 6 remaining tests with hypotheses. The Phase 3-6 session narratives at the bottom show how Bugs A/B/C were each investigated — same pattern works for the next bug.
2. Recommended first attack: **Bug D** (`shared walls › move two separate boxes toward each other, save`). It's the cleanest remaining ghost, and it's the demote-side sibling of Bug C — a model-layer reproducer should land in ~1 file.

## How to work

- Use the `superpowers:systematic-debugging` skill. Phase 1 (root-cause investigation via model-layer reproducer) is what made Bugs A and C tractable. Don't skip to a fix.
- Pattern that's worked twice now: write a `*.diag.test.ts` file at `src/`, reproduce the harness fingerprint without Playwright, bisect to a single file:line, then choose fix surface (decision oracle vs apply layer vs sync). Bug A and Bug C both fixed at the decision oracle (`decideReparent`).
- Before coding a fix: write the hypothesis + 2-3 fix-surface options in chat, get user agreement. The user has explicit feedback against bandaid/incremental edits.
- After each fix: `npx vitest run` and `npx playwright test e2e/harness.spec.ts --workers=8`.
- After verifying the fix moves the harness count: commit code + DEBUG_PLAN update as **two separate commits**. Don't commit the e2e artifact churn — those PNGs/JSONs regenerate on every run.

## Important constraints

- The user is the architect. When stuck or uncertain, surface the impasse rather than thrashing.
- Don't skip tests to make the suite pass. The 2 currently-failing vitest tests are *intentional pins* of deferred apply-layer bugs — leave them failing.
- 3+ failed fix attempts on the same bug = stop and question the architecture (per the systematic-debugging skill).

## Open question worth raising early

Bugs A, B, C are all decision-oracle guards stacked on top of an apply layer that still mishandles edge cases (the 2 deferred vitest pins prove this). At some point a fix at `applyReparentFrame` + `unifiedDocSync` would replace all the guards with a single correct apply path. Worth asking the user whether to keep adding guards (Bug D follows the same pattern) or to take an architectural pass at the apply layer once Bug D is understood.

## Recent commits

```
79692d1 docs(debug): clean cruft, add Current open failures table
ee6bac9 docs(debug): record Bug C outcome (139/6) + Bug D follow-up
8fb4593 fix(reparent): prose-row guard in decideReparent (Bug C)
9a477d1 docs(debug): record Bug B outcome + Group A re-hypothesis
eb74556 fix(reparent): grab-offset preserved on promote/demote (Bug B)
537ee5e fix(reparent): doc-bound guard in decideReparent (Bug A)
```
