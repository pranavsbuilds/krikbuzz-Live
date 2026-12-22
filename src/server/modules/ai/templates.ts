import type { DismissalType, ExtrasType } from "../simulator/engine.js";

export interface BallCommentaryInput {
  seq: number;
  innings: 1 | 2;
  overLabel: string; // e.g. "1.3"
  batterName: string;
  bowlerName: string;
  runsOffBat: number;
  extrasType: ExtrasType | null;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  dismissalType: DismissalType | null;
  scoreRuns: number;
  scoreWickets: number;
}

/**
 * Grounded deterministic 1-line cricket commentary template.
 * Uses strictly the supplied structured ball fields — never invents stats.
 */
export function buildFallbackCommentary(ball: BallCommentaryInput): string {
  const scoreTag = `(${ball.scoreRuns}/${ball.scoreWickets})`;

  if (ball.isWicket) {
    const how =
      ball.dismissalType === "bowled"
        ? "bowled!"
        : ball.dismissalType === "caught"
          ? "caught!"
          : ball.dismissalType === "lbw"
            ? "trapped LBW!"
            : "run out!";
    return `${ball.overLabel} WICKET! ${ball.batterName} is ${how} Off ${ball.bowlerName} ${scoreTag}.`;
  }

  if (ball.extrasType === "wide") {
    return `${ball.overLabel} Wide ball from ${ball.bowlerName}, ${ball.totalRuns} extra run ${scoreTag}.`;
  }

  if (ball.extrasType === "no_ball") {
    const batNote =
      ball.runsOffBat > 0
        ? ` plus ${ball.runsOffBat} off the bat from ${ball.batterName}`
        : "";
    return `${ball.overLabel} No ball by ${ball.bowlerName}${batNote}, ${ball.totalRuns} runs added ${scoreTag}.`;
  }

  switch (ball.runsOffBat) {
    case 0:
      return `${ball.overLabel} Dot ball, ${ball.bowlerName} keeps ${ball.batterName} quiet ${scoreTag}.`;
    case 1:
      return `${ball.overLabel} ${ball.batterName} taps a single off ${ball.bowlerName} ${scoreTag}.`;
    case 2:
      return `${ball.overLabel} ${ball.batterName} works two runs off ${ball.bowlerName} ${scoreTag}.`;
    case 3:
      return `${ball.overLabel} Good running, ${ball.batterName} takes three off ${ball.bowlerName} ${scoreTag}.`;
    case 4:
      return `${ball.overLabel} FOUR! ${ball.batterName} drives ${ball.bowlerName} to the boundary ${scoreTag}.`;
    case 6:
      return `${ball.overLabel} SIX! ${ball.batterName} launches ${ball.bowlerName} over the ropes ${scoreTag}.`;
    default:
      return `${ball.overLabel} ${ball.batterName} scores ${ball.runsOffBat} off ${ball.bowlerName} ${scoreTag}.`;
  }
}
