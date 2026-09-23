#!/bin/bash
# Round-trip fidelity test for Gridpad serialization.
# Usage: ./test-roundtrip.sh [snapshot|diff|reset]
#
# Workflow:
#   1. ./test-roundtrip.sh snapshot    — save a copy of the .md before editing
#   2. Open test-roundtrip-full.md in Gridpad (Cmd+O), make edits, Cmd+S
#   3. ./test-roundtrip.sh diff        — show what changed
#   4. ./test-roundtrip.sh reset       — restore original for next test

FILE="test-roundtrip-full.md"
SNAPSHOT=".test-snapshot.md"
DIR="$(cd "$(dirname "$0")" && pwd)"

cd "$DIR"

case "${1:-help}" in
  snapshot)
    cp "$FILE" "$SNAPSHOT"
    echo "✓ Snapshot saved to $SNAPSHOT ($(wc -l < "$FILE") lines)"
    echo "  Now open $FILE in Gridpad, make edits, save (Cmd+S)"
    echo "  Then run: ./test-roundtrip.sh diff"
    ;;

  diff)
    if [ ! -f "$SNAPSHOT" ]; then
      echo "✗ No snapshot found. Run './test-roundtrip.sh snapshot' first."
      exit 1
    fi
    echo "=== Changes after Gridpad save ==="
    echo ""
    # Side-by-side diff with context
    diff --color=always -u "$SNAPSHOT" "$FILE" || true
    echo ""
    echo "--- Stats ---"
    BEFORE=$(wc -l < "$SNAPSHOT")
    AFTER=$(wc -l < "$FILE")
    echo "Lines before: $BEFORE"
    echo "Lines after:  $AFTER"
    echo "Delta:        $((AFTER - BEFORE))"
    echo ""
    # Check specific patterns
    echo "--- Junction char check ---"
    for char in "├" "┬" "┤" "┴" "┼"; do
      BEFORE_COUNT=$(grep -o "$char" "$SNAPSHOT" | wc -l | tr -d ' ')
      AFTER_COUNT=$(grep -o "$char" "$FILE" | wc -l | tr -d ' ')
      if [ "$BEFORE_COUNT" != "$AFTER_COUNT" ]; then
        echo "  ✗ $char: $BEFORE_COUNT → $AFTER_COUNT (LOST)"
      else
        echo "  ✓ $char: $BEFORE_COUNT preserved"
      fi
    done
    echo ""
    echo "--- Text label check ---"
    for label in "Hello" "Left" "Right" "Bottom L" "Bottom R" "Inner" "Outer" "Title" "Name:" "Email:" "End"; do
      if grep -q "$label" "$FILE"; then
        echo "  ✓ \"$label\" present"
      else
        echo "  ✗ \"$label\" MISSING"
      fi
    done
    ;;

  reset)
    if [ ! -f "$SNAPSHOT" ]; then
      echo "✗ No snapshot to restore from."
      exit 1
    fi
    cp "$SNAPSHOT" "$FILE"
    rm "$SNAPSHOT"
    echo "✓ Restored $FILE from snapshot"
    ;;

  help|*)
    echo "Usage: ./test-roundtrip.sh [snapshot|diff|reset]"
    echo ""
    echo "  snapshot  Save current .md as baseline before Gridpad edits"
    echo "  diff      Compare .md after Gridpad save against baseline"
    echo "  reset     Restore .md to pre-edit state"
    ;;
esac
