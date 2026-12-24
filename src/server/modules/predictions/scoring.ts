import type { PredictionBucket } from "../matches/types.js";

export const PREDICTION_BUCKETS = ["0-5", "6-10", "11+"] as const;

export function isValidBucket(value: unknown): value is PredictionBucket {
  return (
    typeof value === "string" &&
    (PREDICTION_BUCKETS as readonly string[]).includes(value)
  );
}

/**
 * Maps total runs scored in an over (including extras) to a prediction bucket:
 *   0..5   -> "0-5"
 *   6..10  -> "6-10"
 *   11+    -> "11+"
 */
export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

/**
 * Scores a prediction against the actual bucket:
 *   10 pts — exact bucket match
 *    3 pts — adjacent bucket ("0-5" <-> "6-10" <-> "11+")
 *    0 pts — opposite bucket ("0-5" vs "11+")
 */
export function scorePrediction(
  predicted: PredictionBucket,
  actual: PredictionBucket,
): number {
  const diff = Math.abs(
    PREDICTION_BUCKETS.indexOf(predicted) - PREDICTION_BUCKETS.indexOf(actual),
  );
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export interface OverSettlement {
  overNum: number;
  actualRuns: number;
  actualBucket: PredictionBucket;
}

export interface InningsSettlementPlan {
  scored: OverSettlement[];
  voidedOvers: number[];
}

/**
 * Resolves which overs to score and which unbowled overs to void when an innings ends.
 * - If the final ball completed a 6-ball over (`overCompleted === true`), that over is scored.
 * - If the innings ended mid-over (all-out or target chased), that partial over is scored
 *   using the runs actually scored in it.
 * - All remaining overs with zero deliveries (`lastBowledOver + 1 .. oversPerInnings - 1`)
 *   are marked for voiding.
 */
export function resolveInningsSettlement(
  oversPerInnings: number,
  lastBowledOverNum: number,
  overRuns: number,
): InningsSettlementPlan {
  const scored: OverSettlement[] = [
    {
      overNum: lastBowledOverNum,
      actualRuns: overRuns,
      actualBucket: bucketForRuns(overRuns),
    },
  ];
  const voidedOvers: number[] = [];
  for (let o = lastBowledOverNum + 1; o < oversPerInnings; o += 1) {
    voidedOvers.push(o);
  }
  return { scored, voidedOvers };
}
