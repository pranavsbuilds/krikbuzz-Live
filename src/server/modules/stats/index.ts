// M2: Pure functions for cricket scorecard computation (runs, wickets, legal-ball overs, run rate)
export interface ScorecardSummary {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}
