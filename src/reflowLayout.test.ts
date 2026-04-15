import { describe, it, expect, vi, beforeAll } from "vitest";
import { prepareWithSegments } from "@chenglou/pretext";
import { reflowMetadata, paintVisibleLines, type Obstacle } from "./reflowLayout";

// ── Canvas mock for Pretext ──────────────────────────────
beforeAll(() => {
  const origCreateElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    const el = origCreateElement(tag);
    if (tag === "canvas") {
      (el as any).getContext = () => ({
        font: "",
        fillStyle: "",
        textBaseline: "",
        fillText: () => {},
        measureText: (text: string) => ({
          width: text.length * 9.6,
          actualBoundingBoxAscent: 12,
          actualBoundingBoxDescent: 4,
        }),
      });
    }
    return el;
  });
});

const FONT = "16px monospace";
const LINE_HEIGHT = 20;
const CANVAS_WIDTH = 600;
const ALL_LINES = 99999; // viewport large enough to get all lines

// Enough text to produce several lines at 600px wide
const SAMPLE_TEXT =
  "The quick brown fox jumps over the lazy dog. " +
  "Pack my box with five dozen liquor jugs. " +
  "How valiantly did brave Xerxes display his fondness for jam. " +
  "The five boxing wizards jump quickly. ";

describe("reflowLayout", () => {
  it("text with no obstacles fills full width", () => {
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const lines = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [], 0, ALL_LINES);

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.x).toBe(0);
    }
  });

  it("text flows around a rect obstacle", () => {
    const obstacle: Obstacle = { x: 100, y: 20, w: 200, h: 40 };
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const lines = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [obstacle], 0, ALL_LINES);

    expect(lines.length).toBeGreaterThan(0);

    const affectedLines = lines.filter((line) => {
      const bandBottom = line.y + LINE_HEIGHT;
      return bandBottom > obstacle.y && line.y < obstacle.y + obstacle.h;
    });

    expect(affectedLines.length).toBeGreaterThan(0);
    const hasNarrowedSlot = affectedLines.some(
      (line) => line.x !== 0 || line.width < CANVAS_WIDTH - 1,
    );
    expect(hasNarrowedSlot).toBe(true);
  });

  it("text wraps to below obstacle — returns to full width", () => {
    const obstacle: Obstacle = { x: 0, y: 0, w: 300, h: 40 };
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const lines = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [obstacle], 0, ALL_LINES);

    const belowObstacle = lines.filter((line) => line.y >= obstacle.y + obstacle.h);
    expect(belowObstacle.length).toBeGreaterThan(0);
    for (const line of belowObstacle) {
      expect(line.x).toBe(0);
    }
  });

  it("empty text produces no lines", () => {
    const prepared = prepareWithSegments("", FONT);
    const lines = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [], 0, ALL_LINES);
    expect(lines).toHaveLength(0);
  });

  it("reflowMetadata returns totalHeight and lineCount without materializing text", () => {
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const meta = reflowMetadata(prepared, CANVAS_WIDTH, LINE_HEIGHT, []);
    expect(meta.totalHeight).toBeGreaterThan(0);
    expect(meta.lineCount).toBeGreaterThan(0);
  });

  it("obstacle covering full width skips that line band", () => {
    const obstacle: Obstacle = { x: 0, y: 0, w: CANVAS_WIDTH, h: LINE_HEIGHT };
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const lines = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [obstacle], 0, ALL_LINES);

    const firstBandLines = lines.filter((line) => line.y === 0);
    expect(firstBandLines).toHaveLength(0);

    const belowLines = lines.filter((line) => line.y >= LINE_HEIGHT);
    expect(belowLines.length).toBeGreaterThan(0);
  });

  it("paintVisibleLines returns only lines in viewport", () => {
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const all = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [], 0, ALL_LINES);
    const visible = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [], 0, 40);
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThanOrEqual(all.length);
    for (const line of visible) {
      expect(line.y).toBeLessThan(40 + LINE_HEIGHT);
    }
  });

  it("paintVisibleLines with scroll offset skips top lines", () => {
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const all = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [], 0, ALL_LINES);
    if (all.length < 3) return;
    const visible = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [], 40, 40);
    expect(visible.length).toBeGreaterThan(0);
    for (const line of visible) {
      expect(line.y).toBeGreaterThanOrEqual(20);
    }
  });

  it("paintVisibleLines with obstacles flows around them", () => {
    const obstacle: Obstacle = { x: 100, y: 20, w: 200, h: 40 };
    const prepared = prepareWithSegments(SAMPLE_TEXT, FONT);
    const visible = paintVisibleLines(prepared, CANVAS_WIDTH, LINE_HEIGHT, [obstacle], 0, 100);
    expect(visible.length).toBeGreaterThan(0);
    const affected = visible.filter(l => {
      const top = l.y, bot = l.y + LINE_HEIGHT;
      return bot > obstacle.y && top < obstacle.y + obstacle.h;
    });
    if (affected.length > 0) {
      expect(affected.some(l => l.x > 0 || l.width < CANVAS_WIDTH - 1)).toBe(true);
    }
  });
});
