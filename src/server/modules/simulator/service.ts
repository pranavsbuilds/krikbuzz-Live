import {
  generateBallCommentary,
  type CommentaryGenerator,
} from "../ai/index.js";
import type {
  BallRecord,
  MatchRecord,
  MatchStore,
  NextMatchPreview,
} from "../matches/types.js";
import {
  bucketForRuns,
  resolveInningsSettlement,
  scorePrediction,
} from "../predictions/scoring.js";
import { formatOvers } from "../stats/index.js";
import {
  toWsBallMessage,
  type BroadcastFn,
  type WsBallMessage,
  type WsMatchEvent,
} from "../ws/index.js";
import {
  createInitialMatchState,
  startSecondInnings,
  stepDelivery,
  stepEndOfOver,
  type DeliveryStepResult,
  type InningsSummary,
  type RngFn,
  type SimulateScenario,
} from "./engine.js";
import { KeyedMutex } from "./mutex.js";
import { getTeamById, toTeamSummary } from "./teams.js";
import { resolveToss } from "./toss.js";
import {
  UPCOMING_SEASONS_BUFFER,
  advanceTournamentAfterFixture,
  createNextSeasonTournament,
  makeTournamentId,
  type FixtureRecord,
  type TournamentRecord,
} from "./tournament.js";

export class MatchNotFoundError extends Error {
  constructor(matchId: string) {
    super(`Match not found: ${matchId}`);
    this.name = "MatchNotFoundError";
  }
}

export interface SimulatorHooks {
  onOverComplete?: (ctx: {
    matchId: string;
    cycle: number;
    innings: 1 | 2;
    overNum: number;
    overRuns: number;
  }) => Promise<void> | void;
  onInningsEnd?: (ctx: {
    matchId: string;
    cycle: number;
    innings: 1 | 2;
    summary: InningsSummary;
  }) => Promise<void> | void;
}

export interface SimulatorServiceOptions {
  store: MatchStore;
  broadcast: BroadcastFn;
  commentaryGenerator?: CommentaryGenerator;
  hooks?: SimulatorHooks;
  rng?: RngFn;
  retentionCount?: number;
  tournamentRetentionCount?: number;
  mutex?: KeyedMutex;
  defaultPreOverPauseTicks?: number;
}

export interface StepMatchResult {
  balls: WsBallMessage[];
  events: WsMatchEvent[];
  match: {
    id: string;
    title: string;
    status: MatchRecord["status"];
    cycle: number;
    currentInnings: 1 | 2;
    lastSeq: number;
    toss: MatchRecord["toss"];
    tournamentId: string | null;
    fixtureId: string | null;
    nextFixturePreview: NextMatchPreview | null;
  };
}

export class SimulatorService {
  private readonly mutex: KeyedMutex;
  private readonly store: MatchStore;
  private readonly broadcast: BroadcastFn;
  private readonly commentaryGenerator: CommentaryGenerator;
  private readonly hooks: SimulatorHooks;
  private readonly rng: RngFn;
  private readonly retentionCount: number;
  private readonly tournamentRetentionCount: number;
  private readonly defaultPreOverPauseTicks: number;
  private pendingCommentary = new Set<Promise<void>>();

  constructor(options: SimulatorServiceOptions) {
    this.mutex = options.mutex ?? new KeyedMutex();
    this.store = options.store;
    this.broadcast = options.broadcast;
    this.commentaryGenerator =
      options.commentaryGenerator ?? generateBallCommentary;
    this.hooks = options.hooks ?? {};
    this.rng = options.rng ?? Math.random;
    this.retentionCount =
      options.retentionCount ?? Number(process.env.BALL_RETENTION_COUNT ?? 5000);
    // Keep explicit retentionCount-only callers on legacy ball-level pruning
    this.tournamentRetentionCount =
      options.tournamentRetentionCount ??
      (options.retentionCount !== undefined
        ? 0
        : Number(process.env.TOURNAMENT_RETENTION_COUNT ?? 1150));
    this.defaultPreOverPauseTicks =
      options.defaultPreOverPauseTicks ??
      Number(process.env.PRE_OVER_PAUSE_TICKS ?? 3);
  }

  getMutex(): KeyedMutex {
    return this.mutex;
  }

  /**
   * Waits for any in-flight async commentary tasks (useful in tests/graceful shutdown).
   */
  async flushCommentary(): Promise<void> {
    await Promise.allSettled(Array.from(this.pendingCommentary));
  }

  async stepMatch(
    matchId: string,
    scenario: SimulateScenario = "random",
  ): Promise<StepMatchResult> {
    return this.mutex.run(matchId, async () => {
      const committed = await this.store.withTransaction(async (tx) => {
        const match = await tx.getMatchForUpdate(matchId);
        if (!match) {
          throw new MatchNotFoundError(matchId);
        }
        const previousTournamentId = match.tournamentId;

        const preEvents: WsMatchEvent[] = [];
        const postEvents: WsMatchEvent[] = [];
        const overHooks: Array<{
          matchId: string;
          cycle: number;
          innings: 1 | 2;
          overNum: number;
          overRuns: number;
        }> = [];
        const inningsHooks: Array<{
          matchId: string;
          cycle: number;
          innings: 1 | 2;
          summary: InningsSummary;
        }> = [];

        let currentMatch: MatchRecord = { ...match };
        let engineState = currentMatch.engineState;

        const insertedBalls: Array<{ record: BallRecord; wsMessage: WsBallMessage }> = [];
        let lastSettledOver: { innings: 1 | 2; overNum: number } | null = null;

        // Pre-ball rollover transition if sitting in innings_break or completed:
        // Split transition from ball 1 so fans always have a window to predict Over 1.
        if (engineState.phase === "innings_break") {
          engineState = {
            ...startSecondInnings(engineState),
            preOverPauseTicks: this.defaultPreOverPauseTicks,
          };
          currentMatch.status = "live";
          currentMatch.currentInnings = 2;
          currentMatch.engineState = engineState;
          currentMatch.updatedAt = new Date().toISOString();

          preEvents.push({
            type: "new_innings",
            matchId: currentMatch.id,
            cycle: currentMatch.cycle,
            innings: 2,
            battingTeam: toTeamSummary(getTeamById(engineState.inningsState.battingTeamId)),
            bowlingTeam: toTeamSummary(getTeamById(engineState.inningsState.bowlingTeamId)),
            target: engineState.target!,
          });

          await tx.saveMatch(currentMatch);
          return {
            match: currentMatch,
            preEvents,
            insertedBalls,
            postEvents,
            overHooks,
            inningsHooks,
            lastSettledOver,
            previousTournamentId,
          };
        } else if (engineState.phase === "completed") {
          const nextCycle = currentMatch.cycle + 1;
          const preview = currentMatch.nextFixturePreview;

          if (preview) {
            const teamA = getTeamById(preview.teamA.id);
            const teamB = getTeamById(preview.teamB.id);
            const freshToss = preview.toss;
            engineState = {
              ...createInitialMatchState(
                teamA.id,
                teamB.id,
                freshToss,
                currentMatch.oversPerInnings,
              ),
              preOverPauseTicks: this.defaultPreOverPauseTicks,
            };
            currentMatch = {
              ...currentMatch,
              title: `${teamA.shortName} vs ${teamB.shortName} — ${preview.round === "FINAL" ? "Final" : `${preview.round}${preview.slot}`}`,
              teamAId: teamA.id,
              teamAName: teamA.name,
              teamBId: teamB.id,
              teamBName: teamB.name,
              status: "live",
              cycle: nextCycle,
              currentInnings: 1,
              toss: freshToss,
              tournamentId: preview.tournamentId,
              fixtureId: preview.fixtureId,
              engineState,
              nextFixturePreview: null,
              updatedAt: new Date().toISOString(),
            };

            // Mark the new fixture live in tournament_fixtures
            const nextFixtures = await tx.getFixturesByTournament(preview.tournamentId);
            const targetFixture = nextFixtures.find((f) => f.id === preview.fixtureId);
            if (targetFixture) {
              targetFixture.status = "live";
              targetFixture.cycle = nextCycle;
              targetFixture.toss = freshToss;
              await tx.applyTournamentMutation({ updatedFixtures: [targetFixture] });
            }

            preEvents.push({
              type: "match_reset",
              matchId: currentMatch.id,
              cycle: nextCycle,
              tournamentId: preview.tournamentId,
              fixtureId: preview.fixtureId,
              round: preview.round,
              slot: preview.slot,
              seasonNumber: preview.seasonNumber,
              teamA: toTeamSummary(teamA),
              teamB: toTeamSummary(teamB),
              toss: freshToss,
            });
          } else {
            // Non-tournament fallback: instant fresh toss on same pair
            const teamA = getTeamById(currentMatch.teamAId);
            const teamB = getTeamById(currentMatch.teamBId);
            const freshToss = resolveToss(teamA, teamB);
            engineState = {
              ...createInitialMatchState(
                teamA.id,
                teamB.id,
                freshToss,
                currentMatch.oversPerInnings,
              ),
              preOverPauseTicks: this.defaultPreOverPauseTicks,
            };
            currentMatch = {
              ...currentMatch,
              status: "live",
              cycle: nextCycle,
              currentInnings: 1,
              toss: freshToss,
              engineState,
              nextFixturePreview: null,
              updatedAt: new Date().toISOString(),
            };
            preEvents.push({
              type: "match_reset",
              matchId: currentMatch.id,
              cycle: nextCycle,
              tournamentId: null,
              fixtureId: null,
              round: null,
              slot: null,
              seasonNumber: null,
              teamA: toTeamSummary(teamA),
              teamB: toTeamSummary(teamB),
              toss: freshToss,
            });
          }

          await tx.saveMatch(currentMatch);
          return {
            match: currentMatch,
            preEvents,
            insertedBalls,
            postEvents,
            overHooks,
            inningsHooks,
            lastSettledOver,
            previousTournamentId,
          };
        }

        // Persisted pre-over pause countdown (survives server restarts)
        if ((engineState.preOverPauseTicks ?? 0) > 0) {
          engineState = {
            ...engineState,
            preOverPauseTicks: (engineState.preOverPauseTicks ?? 0) - 1,
          };
          currentMatch.engineState = engineState;
          currentMatch.updatedAt = new Date().toISOString();
          await tx.saveMatch(currentMatch);
          return {
            match: currentMatch,
            preEvents,
            insertedBalls,
            postEvents,
            overHooks,
            inningsHooks,
            lastSettledOver,
            previousTournamentId,
          };
        }

        // Execute shared delivery engine
        const stepResults: DeliveryStepResult[] =
          scenario === "end_of_over"
            ? stepEndOfOver(engineState, this.rng)
            : [stepDelivery(engineState, scenario, this.rng)];

        for (const step of stepResults) {
          engineState = step.nextState;
          const ballRecord = await tx.insertBall(currentMatch.id, {
            cycle: currentMatch.cycle,
            innings: step.ball.innings,
            overNum: step.ball.overNum,
            ballInOver: step.ball.ballInOver,
            isLegal: step.ball.isLegal,
            runsOffBat: step.ball.runsOffBat,
            extrasType: step.ball.extrasType,
            extrasRuns: step.ball.extrasRuns,
            totalRuns: step.ball.totalRuns,
            isWicket: step.ball.isWicket,
            dismissalType: step.ball.dismissalType,
            batterId: step.ball.batterId,
            batterName: step.ball.batterName,
            nonStrikerId: step.ball.nonStrikerId,
            bowlerId: step.ball.bowlerId,
            bowlerName: step.ball.bowlerName,
            dismissedId: step.ball.dismissedId,
          });
          currentMatch.lastSeq = ballRecord.seq;

          const wsMessage = toWsBallMessage(ballRecord, step.ball.scorecard);
          insertedBalls.push({ record: ballRecord, wsMessage });

          if (
            step.overCompleted &&
            step.completedOverNum !== null &&
            step.completedOverRuns !== null
          ) {
            await tx.scorePendingOverPredictions(
              currentMatch.id,
              currentMatch.cycle,
              step.ball.innings,
              step.completedOverNum,
              step.completedOverRuns,
              bucketForRuns(step.completedOverRuns),
              scorePrediction,
            );
            lastSettledOver = {
              innings: step.ball.innings,
              overNum: step.completedOverNum,
            };

            overHooks.push({
              matchId: currentMatch.id,
              cycle: currentMatch.cycle,
              innings: step.ball.innings,
              overNum: step.completedOverNum,
              overRuns: step.completedOverRuns,
            });
          }

          if (step.inningsEnded && step.endedInningsSummary) {
            const settlement = resolveInningsSettlement(
              currentMatch.oversPerInnings,
              step.ball.overNum,
              step.overCompleted && step.completedOverRuns !== null
                ? step.completedOverRuns
                : step.nextState.inningsState.overRuns,
            );
            for (const s of settlement.scored) {
              await tx.scorePendingOverPredictions(
                currentMatch.id,
                currentMatch.cycle,
                step.endedInningsSummary.innings,
                s.overNum,
                s.actualRuns,
                s.actualBucket,
                scorePrediction,
              );
              lastSettledOver = {
                innings: step.endedInningsSummary.innings,
                overNum: s.overNum,
              };
            }
            for (const voidOverNum of settlement.voidedOvers) {
              await tx.voidPendingOverPredictions(
                currentMatch.id,
                currentMatch.cycle,
                step.endedInningsSummary.innings,
                voidOverNum,
              );
              lastSettledOver = {
                innings: step.endedInningsSummary.innings,
                overNum: step.ball.overNum,
              };
            }

            inningsHooks.push({
              matchId: currentMatch.id,
              cycle: currentMatch.cycle,
              innings: step.endedInningsSummary.innings,
              summary: step.endedInningsSummary,
            });

            if (!step.matchEnded) {
              postEvents.push({
                type: "innings_end",
                matchId: currentMatch.id,
                cycle: currentMatch.cycle,
                innings: step.endedInningsSummary.innings,
                summary: step.endedInningsSummary,
                target: engineState.target,
              });
            }
          }

          if (step.matchEnded && step.winnerTeamId && step.resultSummary) {
            const winnerTeam = getTeamById(step.winnerTeamId);
            let isFinal = false;
            let championSummary = null;
            let nextPreview: NextMatchPreview;

            if (currentMatch.tournamentId && currentMatch.fixtureId) {
              const tournament = await tx.getTournament(currentMatch.tournamentId);
              const fixtures = await tx.getFixturesByTournament(currentMatch.tournamentId);

              if (tournament) {
                const preNextT = await tx.getTournament(makeTournamentId(tournament.seasonNumber + 1));
                const preNextFixtures =
                  preNextT && preNextT.status === "upcoming"
                    ? await tx.getFixturesByTournament(preNextT.id)
                    : [];
                const preShuffledNext =
                  preNextT && preNextT.status === "upcoming" && preNextFixtures.length > 0
                    ? { tournament: preNextT, fixtures: preNextFixtures }
                    : null;

                const adv = advanceTournamentAfterFixture(
                  tournament,
                  fixtures,
                  currentMatch.fixtureId,
                  {
                    winnerTeamId: step.winnerTeamId,
                    resultSummary: step.resultSummary,
                    innings1: engineState.innings1Summary!,
                    innings2: engineState.innings2Summary!,
                    toss: currentMatch.toss,
                    cycle: currentMatch.cycle,
                  },
                  this.rng,
                  preShuffledNext,
                );

                const newUpcomingTournaments: TournamentRecord[] = [];
                const newUpcomingFixtures: FixtureRecord[] = [];
                if (adv.seasonCompleted) {
                  for (let offset = 1; offset <= UPCOMING_SEASONS_BUFFER; offset++) {
                    const sn = adv.nextTournament.seasonNumber + offset;
                    const existing = await tx.getTournament(makeTournamentId(sn));
                    if (!existing) {
                      const created = createNextSeasonTournament(sn, this.rng, { status: "upcoming" });
                      newUpcomingTournaments.push(created.tournament);
                      newUpcomingFixtures.push(...created.fixtures);
                    }
                  }
                }

                await tx.applyTournamentMutation({
                  updatedTournaments: adv.promotedTournament
                    ? [adv.tournament, adv.promotedTournament]
                    : [adv.tournament],
                  createdTournaments: adv.seasonCompleted
                    ? adv.promotedTournament
                      ? newUpcomingTournaments
                      : [adv.nextTournament, ...newUpcomingTournaments]
                    : [],
                  updatedFixtures: adv.updatedFixtures,
                  createdFixtures: [...adv.createdFixtures, ...newUpcomingFixtures],
                });

                isFinal = adv.seasonCompleted;
                if (adv.seasonCompleted) {
                  championSummary = toTeamSummary(winnerTeam);
                }

                const nextTeamA = getTeamById(adv.nextFixture.teamAId);
                const nextTeamB = getTeamById(adv.nextFixture.teamBId);
                const nextToss = adv.nextFixture.toss ?? resolveToss(nextTeamA, nextTeamB);

                nextPreview = {
                  tournamentId: adv.nextTournament.id,
                  seasonNumber: adv.nextTournament.seasonNumber,
                  fixtureId: adv.nextFixture.id,
                  round: adv.nextFixture.round,
                  slot: adv.nextFixture.slot,
                  teamA: toTeamSummary(nextTeamA),
                  teamB: toTeamSummary(nextTeamB),
                  toss: nextToss,
                };
              } else {
                const teamA = getTeamById(currentMatch.teamAId);
                const teamB = getTeamById(currentMatch.teamBId);
                nextPreview = {
                  tournamentId: currentMatch.tournamentId,
                  seasonNumber: 1,
                  fixtureId: currentMatch.fixtureId,
                  round: "FINAL",
                  slot: 1,
                  teamA: toTeamSummary(teamA),
                  teamB: toTeamSummary(teamB),
                  toss: resolveToss(teamA, teamB),
                };
              }
            } else {
              const teamA = getTeamById(currentMatch.teamAId);
              const teamB = getTeamById(currentMatch.teamBId);
              nextPreview = {
                tournamentId: "standalone",
                seasonNumber: 1,
                fixtureId: "standalone",
                round: "FINAL",
                slot: 1,
                teamA: toTeamSummary(teamA),
                teamB: toTeamSummary(teamB),
                toss: resolveToss(teamA, teamB),
              };
            }

            currentMatch.nextFixturePreview = nextPreview;
            postEvents.push({
              type: "match_end",
              matchId: currentMatch.id,
              cycle: currentMatch.cycle,
              winner: toTeamSummary(winnerTeam),
              resultSummary: step.resultSummary,
              isFinal,
              champion: championSummary,
              nextMatchPreview: nextPreview,
            });
          }
        }

        currentMatch.status = engineState.phase;
        currentMatch.currentInnings = engineState.currentInnings;
        currentMatch.engineState = engineState;
        currentMatch.updatedAt = new Date().toISOString();

        await tx.saveMatch(currentMatch);

        return {
          match: currentMatch,
          preEvents,
          insertedBalls,
          postEvents,
          overHooks,
          inningsHooks,
          lastSettledOver,
          previousTournamentId,
        };
      });

      // === Post-commit: immediate sub-second broadcast (never before DB commit) ===
      const emittedEvents: WsMatchEvent[] = [];

      for (const evt of committed.preEvents) {
        this.broadcast(matchId, evt);
        emittedEvents.push(evt);

        // Rolling retention on match rollover (last_seq never resets)
        if (evt.type === "match_reset") {
          const isNewSeason =
            Boolean(committed.previousTournamentId) &&
            committed.previousTournamentId !== committed.match.tournamentId;

          if (this.tournamentRetentionCount > 0 && isNewSeason) {
            void this.store
              .pruneOldestCompletedTournaments(
                matchId,
                this.tournamentRetentionCount,
                committed.match.tournamentId,
              )
              .catch((err) => {
                console.error(`Tournament retention prune failed for ${matchId}:`, err);
              });
          } else if (this.tournamentRetentionCount <= 0 && this.retentionCount > 0) {
            const minSeqToKeep = committed.match.lastSeq - this.retentionCount + 1;
            if (minSeqToKeep > 1) {
              void this.store.pruneBallsBefore(matchId, minSeqToKeep).catch((err) => {
                console.error(`Ball retention prune failed for ${matchId}:`, err);
              });
            }
          }
        }
      }

      for (const item of committed.insertedBalls) {
        this.broadcast(matchId, item.wsMessage);
        emittedEvents.push(item.wsMessage);

        // Decoupled fire-and-forget AI commentary patch
        const task = this.dispatchCommentary(item.record, item.wsMessage.scorecard);
        this.pendingCommentary.add(task);
        void task.finally(() => {
          this.pendingCommentary.delete(task);
        });
      }

      for (const evt of committed.postEvents) {
        this.broadcast(matchId, evt);
        emittedEvents.push(evt);
      }

      if (committed.lastSettledOver) {
        const tournamentId =
          committed.match.tournamentId &&
          committed.match.tournamentId !== "standalone"
            ? committed.match.tournamentId
            : null;
        const [seasonLeaderboard, matchLeaderboard] = tournamentId
          ? await Promise.all([
              this.store.getSeasonLeaderboard(matchId, tournamentId),
              this.store.getLeaderboard(matchId, committed.match.cycle),
            ])
          : [null, await this.store.getLeaderboard(matchId, committed.match.cycle)];

        const lbEvent: WsMatchEvent = {
          type: "leaderboard_update",
          matchId,
          cycle: committed.match.cycle,
          innings: committed.lastSettledOver.innings,
          overNum: committed.lastSettledOver.overNum,
          scope: seasonLeaderboard ? "season" : "match",
          tournamentId,
          leaderboard: seasonLeaderboard ?? matchLeaderboard,
          matchLeaderboard,
        };
        this.broadcast(matchId, lbEvent);
        emittedEvents.push(lbEvent);
      }

      // Non-blocking lifecycle hooks (M4 prediction scoring, G2 innings summary)
      for (const h of committed.overHooks) {
        if (this.hooks.onOverComplete) {
          void Promise.resolve(this.hooks.onOverComplete(h)).catch((err) => {
            console.error("onOverComplete hook error:", err);
          });
        }
      }
      for (const h of committed.inningsHooks) {
        if (this.hooks.onInningsEnd) {
          void Promise.resolve(this.hooks.onInningsEnd(h)).catch((err) => {
            console.error("onInningsEnd hook error:", err);
          });
        }
      }

      return {
        balls: committed.insertedBalls.map((i) => i.wsMessage),
        events: emittedEvents,
        match: {
          id: committed.match.id,
          title: committed.match.title,
          status: committed.match.status,
          cycle: committed.match.cycle,
          currentInnings: committed.match.currentInnings,
          lastSeq: committed.match.lastSeq,
          toss: committed.match.toss,
          tournamentId: committed.match.tournamentId,
          fixtureId: committed.match.fixtureId,
          nextFixturePreview: committed.match.nextFixturePreview,
        },
      };
    });
  }

  private async dispatchCommentary(
    ball: BallRecord,
    scorecard: WsBallMessage["scorecard"],
  ): Promise<void> {
    try {
      const overLabel = ball.isLegal
        ? `${ball.overNum}.${ball.ballInOver}`
        : `${formatOvers(scorecard?.legalBalls ?? ball.overNum * 6)}`;

      const result = await this.commentaryGenerator({
        matchId: ball.matchId,
        cycle: ball.cycle,
        seq: ball.seq,
        innings: ball.innings,
        overLabel,
        batterName: ball.batterName,
        bowlerName: ball.bowlerName,
        runsOffBat: ball.runsOffBat,
        extrasType: ball.extrasType,
        extrasRuns: ball.extrasRuns,
        totalRuns: ball.totalRuns,
        isWicket: ball.isWicket,
        dismissalType: ball.dismissalType,
        scoreRuns: scorecard?.runs ?? 0,
        scoreWickets: scorecard?.wickets ?? 0,
      });

      await this.store.updateBallCommentary(
        ball.matchId,
        ball.seq,
        result.commentary,
        result.source,
      );

      this.broadcast(ball.matchId, {
        type: "commentary",
        matchId: ball.matchId,
        seq: ball.seq,
        cycle: ball.cycle,
        commentary: result.commentary,
        source: result.source,
      });
    } catch (err) {
      console.error(`Async commentary failed for ${ball.matchId}#${ball.seq}:`, err);
    }
  }
}
