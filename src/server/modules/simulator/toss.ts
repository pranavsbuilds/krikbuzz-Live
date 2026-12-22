import { randomInt } from "node:crypto";
import type { Team, TeamSummary } from "./teams.js";

export type TossBit = 0 | 1;
export type TossBits = [TossBit, TossBit];
export type TossDecision = "bat" | "bowl";

export interface TossResult {
  winnerId: string;
  winnerName: string;
  decision: TossDecision;
  battingFirstId: string;
  bowlingFirstId: string;
  bits: TossBits;
}

/**
 * Instant zero-latency toss (~1 µs, synchronous).
 * Bit 0 (winnerBit): 0 => teamA wins, 1 => teamB wins.
 * Bit 1 (decisionBit): 0 => "bat", 1 => "bowl".
 */
export function resolveToss(
  teamA: Pick<Team | TeamSummary, "id" | "name">,
  teamB: Pick<Team | TeamSummary, "id" | "name">,
  bits?: TossBits,
): TossResult {
  const winnerBit: TossBit = bits ? bits[0] : (randomInt(0, 2) as TossBit);
  const decisionBit: TossBit = bits ? bits[1] : (randomInt(0, 2) as TossBit);

  const winner = winnerBit === 0 ? teamA : teamB;
  const loser = winnerBit === 0 ? teamB : teamA;
  const decision: TossDecision = decisionBit === 0 ? "bat" : "bowl";

  const battingFirst = decision === "bat" ? winner : loser;
  const bowlingFirst = decision === "bat" ? loser : winner;

  return {
    winnerId: winner.id,
    winnerName: winner.name,
    decision,
    battingFirstId: battingFirst.id,
    bowlingFirstId: bowlingFirst.id,
    bits: [winnerBit, decisionBit],
  };
}
