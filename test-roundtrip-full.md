# Round-Trip Fidelity Test

This file tests every wireframe pattern. After each edit in Gridpad, save and diff against the original to verify fidelity.



## Test 1: Simple Box

No edits — should pass through unchanged.



┌──────────────┐
│              │
│              │
└──────────────┘



## Test 2: Box With Text Label

Text inside a rect — "Hello" must survive round-trip.



┌──────────────┐
│    Hello     │
└──────────────┘



## Test 3: Junction Characters

├┬┤┴ must be preserved, not canonicalized to ┌┐└┘.



┌───────────┬───────────┐
│  Left     │  Right    │
├───────────┼───────────┤
│  Bottom L │  Bottom R │
└───────────┴───────────┘



## Test 4: Nested Boxes

Inner box inside outer — both must serialize correctly.



┌────────────────────────┐
│  Outer                 │
│  ┌──────────────────┐  │
│  │  Inner            │  │
│  └──────────────────┘  │
└────────────────────────┘



## Test 5: Side By Side

Two separate boxes on the same row.



┌──────┐  ┌──────┐
│  A   │  │  B   │
└──────┘  └──────┘



## Test 6: Multiple Text Labels

Multiple text frames inside one rect.



┌──────────────────────────┐
│      Title               │
├──────────────────────────┤
│  Name:  ┌─────────────┐  │
│         │             │  │
│         └─────────────┘  │
│  Email: ┌─────────────┐  │
│         │             │  │
│         └─────────────┘  │
└──────────────────────────┘



## Test 7: Prose Editing

This prose section tests that typing new text, pressing Enter to add lines, and pressing Backspace to merge lines all preserve the wireframe regions above and below correctly.



┌────────┐
│  End   │
└────────┘



Final prose line.
