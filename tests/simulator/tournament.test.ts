import { describe, expect, it } from "vitest";
import { fastSimulateMatch } from "../../src/server/modules/simulator/engine.js";
import { getTeamById } from "../../src/server/modules/simulator/teams.js";
import { resolveToss } from "../../src/server/modules/simulator/toss.js";
import {
  advanceTournamentAfterFixture,
  createBootTournament,
  createNextSeasonTournament,
  type FixtureRecord,
  type TournamentRecord,
} from "../../src/server/modules/simulator/tournament.js";

describe("BS-M2: IPL 2027 tournament engine", () => {
  it("bootstraps Season 1 live at FINAL with fast-simmed QF1-QF4 and SF1-SF2 (< 200 ms)", () => {
    const start = performance.now();
    const { tournament, fixtures, liveFixture } = createBootTournament();
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(200);
    expect(tournament.seasonNumber).toBe(1);
    expect(tournament.status).toBe("live");
    expect(tournament.championTeamId).toBeNull();

    const qfs = fixtures.filter((f) => f.round === "QF");
    const sfs = fixtures.filter((f) => f.round === "SF");
    const finals = fixtures.filter((f) => f.round === "FINAL");

    expect(qfs).toHaveLength(4);
    expect(sfs).toHaveLength(2);
    expect(finals).toHaveLength(1);

    // All 8 teams appear uniquely across QF1-QF4
    const qfTeams = qfs.flatMap((f) => [f.teamAId, f.teamBId]);
    expect(new Set(qfTeams).size).toBe(8);

    // QF & SF completed via fast sim
    for (const f of [...qfs, ...sfs]) {
      expect(f.status).toBe("completed");
      expect(f.simulatedFast).toBe(true);
      expect(f.toss).not.toBeNull();
      expect(f.winnerTeamId).toMatch(/^(csk|mi|rcb|kkr|srh|rr|dc|pbks)$/);
      expect(f.innings1).not.toBeNull();
      expect(f.innings2).not.toBeNull();
    }

    // FINAL pairs SF1 winner vs SF2 winner and is live with toss
    expect(liveFixture.round).toBe("FINAL");
    expect(liveFixture.status).toBe("live");
    expect(liveFixture.toss).not.toBeNull();
    expect([liveFixture.teamAId, liveFixture.teamBId]).toEqual([
      sfs[0].winnerTeamId,
      sfs[1].winnerTeamId,
    ]);
  });

  it("advances cleanly from Season 1 FINAL through entire Season 2 (QF1-QF4 -> SF1-SF2 -> FINAL)", () => {
    const boot = createBootTournament();
    const tournaments = new Map<string, TournamentRecord>([[boot.tournament.id, boot.tournament]]);
    const fixturesByTournament = new Map<string, FixtureRecord[]>([
      [boot.tournament.id, [...boot.fixtures]],
    ]);

    const applyUpdate = (res: ReturnType<typeof advanceTournamentAfterFixture>) => {
      tournaments.set(res.tournament.id, res.tournament);
      if (res.nextTournament.id !== res.tournament.id) {
        tournaments.set(res.nextTournament.id, res.nextTournament);
      }
      const prevList = fixturesByTournament.get(res.tournament.id) ?? [];
      const updatedMap = new Map(prevList.map((f) => [f.id, f]));
      for (const u of res.updatedFixtures) updatedMap.set(u.id, u);

      if (res.seasonCompleted) {
        fixturesByTournament.set(res.tournament.id, Array.from(updatedMap.values()));
        fixturesByTournament.set(res.nextTournament.id, res.createdFixtures);
      } else {
        for (const c of res.createdFixtures) updatedMap.set(c.id, c);
        fixturesByTournament.set(res.tournament.id, Array.from(updatedMap.values()));
      }
    };

    const simFixture = (f: FixtureRecord, cycle: number) => {
      const toss = f.toss ?? resolveToss(getTeamById(f.teamAId), getTeamById(f.teamBId));
      const sim = fastSimulateMatch(f.teamAId, f.teamBId, toss, 5);
      return {
        winnerTeamId: sim.winnerTeamId!,
        resultSummary: sim.resultSummary!,
        innings1: sim.innings1Summary!,
        innings2: sim.innings2Summary!,
        toss,
        cycle,
      };
    };

    // Complete Season 1 FINAL
    const finalRes = advanceTournamentAfterFixture(
      tournaments.get(boot.tournament.id)!,
      fixturesByTournament.get(boot.tournament.id)!,
      boot.liveFixture.id,
      simFixture(boot.liveFixture, 1),
    );
    expect(finalRes.seasonCompleted).toBe(true);
    expect(finalRes.tournament.status).toBe("completed");
    expect(finalRes.tournament.championTeamId).toBe(finalRes.updatedFixtures[0].winnerTeamId);
    expect(finalRes.nextTournament.seasonNumber).toBe(2);
    expect(finalRes.nextFixture.round).toBe("QF");
    expect(finalRes.nextFixture.slot).toBe(1);
    expect(finalRes.nextFixture.toss).not.toBeNull();
    applyUpdate(finalRes);

    // Play all 7 matches of Season 2: 4 QFs, 2 SFs, 1 FINAL
    let currentTournament = finalRes.nextTournament;
    let currentFixture = finalRes.nextFixture;
    const playedRounds: string[] = [];

    for (let i = 0; i < 7; i++) {
      playedRounds.push(`${currentFixture.round}-${currentFixture.slot}`);
      const res = advanceTournamentAfterFixture(
        tournaments.get(currentTournament.id)!,
        fixturesByTournament.get(currentTournament.id)!,
        currentFixture.id,
        simFixture(currentFixture, i + 2),
      );
      applyUpdate(res);
      currentTournament = res.nextTournament;
      currentFixture = res.nextFixture;
    }

    expect(playedRounds).toEqual(["QF-1", "QF-2", "QF-3", "QF-4", "SF-1", "SF-2", "FINAL-1"]);
    expect(currentTournament.seasonNumber).toBe(3);
    expect(currentFixture.round).toBe("QF");
    expect(currentFixture.slot).toBe(1);
    expect(tournaments.get("ipl-2027-s2")?.championTeamId).toBeTruthy();
  });

  it("promotes a pre-shuffled upcoming season on FINAL without re-shuffling QF1-QF4", () => {
    const boot = createBootTournament();
    const preNext = createNextSeasonTournament(2, undefined, { status: "upcoming" });
    expect(preNext.tournament.status).toBe("upcoming");
    expect(preNext.fixtures).toHaveLength(4);
    expect(preNext.fixtures.every((f) => f.toss === null && f.status === "scheduled")).toBe(true);

    const toss = boot.liveFixture.toss!;
    const sim = fastSimulateMatch(boot.liveFixture.teamAId, boot.liveFixture.teamBId, toss, 5);
    const res = advanceTournamentAfterFixture(
      boot.tournament,
      boot.fixtures,
      boot.liveFixture.id,
      {
        winnerTeamId: sim.winnerTeamId!,
        resultSummary: sim.resultSummary!,
        innings1: sim.innings1Summary!,
        innings2: sim.innings2Summary!,
        toss,
        cycle: 1,
      },
      undefined,
      { tournament: preNext.tournament, fixtures: preNext.fixtures },
    );

    expect(res.seasonCompleted).toBe(true);
    expect(res.promotedTournament?.id).toBe(preNext.tournament.id);
    expect(res.promotedTournament?.status).toBe("live");
    expect(res.createdFixtures).toEqual([]);
    expect(res.nextFixture.id).toBe(preNext.firstFixture.id);
    expect(res.nextFixture.teamAId).toBe(preNext.firstFixture.teamAId);
    expect(res.nextFixture.teamBId).toBe(preNext.firstFixture.teamBId);
    expect(res.nextFixture.toss).not.toBeNull();
  });
});
