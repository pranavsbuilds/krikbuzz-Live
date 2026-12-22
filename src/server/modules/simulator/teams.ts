import rawTeams from "./data/teams.json" with { type: "json" };

export type PlayerRole = "batsman" | "bowler";

export interface Player {
  id: string;
  name: string;
  role: PlayerRole;
}

export interface Team {
  id: string;
  name: string;
  shortName: string;
  color: string;
  players: Player[];
}

export interface TeamSummary {
  id: string;
  name: string;
  shortName: string;
  color: string;
}

export interface TournamentFormat {
  oversPerInnings: number;
  bracket: number[];
}

export interface TeamSheet {
  season: string;
  source: string;
  format: TournamentFormat;
  teams: Team[];
}

let cachedSheet: TeamSheet | null = null;

function validateTeamSheet(data: unknown): TeamSheet {
  if (!data || typeof data !== "object") {
    throw new Error("Team sheet must be an object");
  }
  const sheet = data as TeamSheet;
  if (!sheet.season || !sheet.format || !Array.isArray(sheet.teams)) {
    throw new Error("Team sheet is missing required fields (season, format, teams)");
  }
  if (sheet.format.oversPerInnings !== 5) {
    throw new Error(`Expected oversPerInnings to be 5, got ${sheet.format.oversPerInnings}`);
  }
  if (
    !Array.isArray(sheet.format.bracket) ||
    sheet.format.bracket.join(",") !== "8,4,2,1"
  ) {
    throw new Error(`Expected bracket [8,4,2,1], got ${JSON.stringify(sheet.format.bracket)}`);
  }
  if (sheet.teams.length !== 8) {
    throw new Error(`Expected 8 teams, got ${sheet.teams.length}`);
  }

  const teamIds = new Set<string>();
  const playerIds = new Set<string>();

  for (const team of sheet.teams) {
    if (!team.id || !team.name || !team.shortName || !team.color) {
      throw new Error(`Team is missing required metadata: ${JSON.stringify(team)}`);
    }
    if (teamIds.has(team.id)) {
      throw new Error(`Duplicate team id: ${team.id}`);
    }
    teamIds.add(team.id);

    if (!Array.isArray(team.players) || team.players.length !== 11) {
      throw new Error(`Team ${team.id} must have exactly 11 players`);
    }

    let batsmen = 0;
    let bowlers = 0;
    for (const player of team.players) {
      if (!player.id || !player.name || (player.role !== "batsman" && player.role !== "bowler")) {
        throw new Error(`Invalid player in team ${team.id}: ${JSON.stringify(player)}`);
      }
      if (playerIds.has(player.id)) {
        throw new Error(`Duplicate player id: ${player.id}`);
      }
      playerIds.add(player.id);
      if (player.role === "batsman") batsmen += 1;
      if (player.role === "bowler") bowlers += 1;
    }

    if (batsmen !== 6 || bowlers !== 5) {
      throw new Error(
        `Team ${team.id} must have 6 batsmen and 5 bowlers, got ${batsmen} batsmen and ${bowlers} bowlers`,
      );
    }
  }

  return sheet;
}

export function loadTeamSheet(): TeamSheet {
  if (!cachedSheet) {
    cachedSheet = validateTeamSheet(rawTeams);
  }
  return cachedSheet;
}

export function getTeamById(teamId: string): Team {
  const team = loadTeamSheet().teams.find((t) => t.id === teamId);
  if (!team) {
    throw new Error(`Unknown team id: ${teamId}`);
  }
  return team;
}

export function toTeamSummary(team: Team): TeamSummary {
  return {
    id: team.id,
    name: team.name,
    shortName: team.shortName,
    color: team.color,
  };
}
