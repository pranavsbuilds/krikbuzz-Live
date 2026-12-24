import { describe, expect, it } from "vitest";
import {
  bucketForRuns,
  isValidBucket,
  resolveInningsSettlement,
  scorePrediction,
} from "../../src/server/modules/predictions/scoring.js";

describe("M4-M3: Pure prediction scoring & settlement", () => {
  it("validates buckets strictly", () => {
    expect(isValidBucket("0-5")).toBe(true);
    expect(isValidBucket("6-10")).toBe(true);
    expect(isValidBucket("11+")).toBe(true);
    expect(isValidBucket("12+")).toBe(false);
    expect(isValidBucket(null)).toBe(false);
    expect(isValidBucket(5)).toBe(false);
  });

  it("maps boundary run counts to the right bucket", () => {
    expect(bucketForRuns(0)).toBe("0-5");
    expect(bucketForRuns(5)).toBe("0-5");
    expect(bucketForRuns(6)).toBe("6-10");
    expect(bucketForRuns(10)).toBe("6-10");
    expect(bucketForRuns(11)).toBe("11+");
    expect(bucketForRuns(24)).toBe("11+");
  });

  it("scores exact = 10, adjacent = 3, opposite = 0", () => {
    expect(scorePrediction("0-5", "0-5")).toBe(10);
    expect(scorePrediction("6-10", "6-10")).toBe(10);
    expect(scorePrediction("11+", "11+")).toBe(10);

    expect(scorePrediction("0-5", "6-10")).toBe(3);
    expect(scorePrediction("6-10", "0-5")).toBe(3);
    expect(scorePrediction("6-10", "11+")).toBe(3);
    expect(scorePrediction("11+", "6-10")).toBe(3);

    expect(scorePrediction("0-5", "11+")).toBe(0);
    expect(scorePrediction("11+", "0-5")).toBe(0);
  });

  it("settles full innings with zero voided overs", () => {
    const plan = resolveInningsSettlement(5, 4, 12);
    expect(plan).toEqual({
      scored: [{ overNum: 4, actualRuns: 12, actualBucket: "11+" }],
      voidedOvers: [],
    });
  });

  it("settles partial over on early innings end and voids all remaining unbowled overs", () => {
    // All-out or target chased during Over 2 (overNum = 1) with 4 runs scored in that partial over
    const plan = resolveInningsSettlement(5, 1, 4);
    expect(plan).toEqual({
      scored: [{ overNum: 1, actualRuns: 4, actualBucket: "0-5" }],
      voidedOvers: [2, 3, 4],
    });
  });

  it("handles innings ending inside Over 1 (overNum = 0)", () => {
    const plan = resolveInningsSettlement(5, 0, 7);
    expect(plan).toEqual({
      scored: [{ overNum: 0, actualRuns: 7, actualBucket: "6-10" }],
      voidedOvers: [1, 2, 3, 4],
    });
  });
});
