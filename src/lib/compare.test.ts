import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareReplay } from "@/lib/compare";

describe("compareReplay", () => {
  it("holds stale force after dropout while guardian goes to zero", () => {
    const points = compareReplay({
      tFadeMs: 80,
      tOffMs: 250,
      wallPosition: 0.35,
    });
    const late = points[points.length - 1]!;
    const mid = points.find((point) => point.tMs === 1200)!;
    assert.ok(Math.abs(mid.held) > 0.05);
    assert.ok(Math.abs(late.held) > Math.abs(late.guardian));
    assert.ok(Math.abs(late.guardian) < 0.05);
    assert.ok(Math.abs(late.local) < 0.05);
  });
});
