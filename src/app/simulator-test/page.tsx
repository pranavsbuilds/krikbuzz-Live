"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface TeamSummary {
  id: string;
  name: string;
  shortName: string;
  color: string;
}

interface TossInfo {
  winnerId: string;
  winnerName: string;
  decision: "bat" | "bowl";
  battingFirstId: string;
  bowlingFirstId: string;
}

interface Scorecard {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
}

interface MatchSummary {
  id: string;
  title: string;
  status: string;
  cycle: number;
  currentInnings: number;
  lastSeq: number;
  teamA: TeamSummary;
  teamB: TeamSummary;
  toss: TossInfo;
  scorecard: Scorecard;
  tournament: {
    seasonNumber: number;
    seasonLabel: string;
    round: string | null;
    slot: number | null;
  } | null;
}

interface FixtureSummary {
  id: string;
  round: string;
  slot: number;
  status: string;
  teamA: TeamSummary;
  teamB: TeamSummary;
  winnerTeamId: string | null;
  resultSummary: string | null;
}

interface TournamentSeason {
  seasonNumber: number;
  seasonLabel: string;
  status: string;
  championTeamName: string | null;
  fixtures: FixtureSummary[];
}

interface BallEvent {
  type: "ball";
  matchId: string;
  seq: number;
  cycle: number;
  innings: 1 | 2;
  overNum: number;
  ballInOver: number;
  isLegal: boolean;
  runsOffBat: number;
  extrasType: "wide" | "no_ball" | null;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  dismissalType: string | null;
  batter: { id: string; name: string };
  bowler: { id: string; name: string };
  commentary: string | null;
  commentarySrc: "llm" | "fallback" | null;
  createdAt: string;
  scorecard?: Scorecard;
}

interface LifecycleEntry {
  id: string;
  type: string;
  summary: string;
  time: string;
}

type WsState = "connecting" | "open" | "closed" | "error";

const SCENARIOS = [
  "random",
  "dot",
  "1",
  "2",
  "3",
  "4",
  "6",
  "wicket",
  "wide",
  "no_ball",
  "end_of_over",
] as const;

function badgeForBall(ball: BallEvent): { label: string; bg: string; color: string; border: string } {
  if (ball.isWicket) return { label: "W", bg: "var(--live-bg)", color: "var(--live-fg)", border: "var(--live-border)" };
  if (ball.extrasType === "wide") return { label: "WD", bg: "var(--upcoming-bg)", color: "var(--upcoming-fg)", border: "var(--upcoming-border)" };
  if (ball.extrasType === "no_ball") return { label: `NB+${ball.runsOffBat}`, bg: "var(--upcoming-bg)", color: "var(--upcoming-fg)", border: "var(--upcoming-border)" };
  if (ball.runsOffBat === 6) return { label: "6", bg: "var(--six-bg)", color: "var(--six-fg)", border: "var(--six-border)" };
  if (ball.runsOffBat === 4) return { label: "4", bg: "var(--result-bg)", color: "var(--result-fg)", border: "var(--result-border)" };
  return { label: String(ball.totalRuns), bg: "var(--track-bg)", color: "var(--text-primary)", border: "var(--outline)" };
}

export default function SimulatorTestPage() {
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [season, setSeason] = useState<TournamentSeason | null>(null);
  const [scorecard, setScorecard] = useState<Scorecard | null>(null);
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [events, setEvents] = useState<LifecycleEntry[]>([]);
  const [wsState, setWsState] = useState<WsState>("connecting");
  const [lastSeq, setLastSeq] = useState(0);
  const [adminToken, setAdminToken] = useState("");
  const [adminStatus, setAdminStatus] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef(0);

  const pushEvent = useCallback((type: string, summary: string) => {
    setEvents((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        type,
        summary,
        time: new Date().toLocaleTimeString(),
      },
      ...prev.slice(0, 19),
    ]);
  }, []);

  const fetchSnapshot = useCallback(async () => {
    try {
      const [mRes, tRes] = await Promise.all([
        fetch("/api/matches"),
        fetch("/api/tournament"),
      ]);
      if (mRes.ok) {
        const mData = (await mRes.json()) as { matches: MatchSummary[] };
        const demo = mData.matches.find((m) => m.id === "demo") ?? mData.matches[0] ?? null;
        if (demo) {
          setMatch(demo);
          setScorecard(demo.scorecard);
        }
      }
      if (tRes.ok) {
        const tData = (await tRes.json()) as { season: TournamentSeason | null };
        setSeason(tData.season);
      }
    } catch {
      // Snapshot errors surface via WS state badge
    }
  }, []);

  const connectWs = useCallback(
    (sinceSeq: number) => {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      const proto = window.location.protocol === "https:" ? "wss" : "ws";
      const url = `${proto}://${window.location.host}/ws?matchId=demo&since=${sinceSeq}`;
      setWsState("connecting");

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsState("open");
        pushEvent("ws", `Connected (since=${sinceSeq})`);
      };

      ws.onmessage = (raw) => {
        try {
          const msg = JSON.parse(raw.data) as Record<string, unknown>;
          const type = String(msg.type);

          if (type === "ball") {
            const ball = msg as unknown as BallEvent;
            if (ball.seq > lastSeqRef.current) {
              lastSeqRef.current = ball.seq;
              setLastSeq(ball.seq);
            }
            if (ball.scorecard) {
              setScorecard(ball.scorecard);
            }
            setBalls((prev) => {
              if (prev.some((b) => b.seq === ball.seq)) return prev;
              return [ball, ...prev].slice(0, 60);
            });
          } else if (type === "commentary") {
            const seq = Number(msg.seq);
            const commentary = String(msg.commentary);
            const source = String(msg.source) as "llm" | "fallback";
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === seq ? { ...b, commentary, commentarySrc: source } : b,
              ),
            );
          } else if (type === "innings_end") {
            const summary = msg.summary as { runs: number; wickets: number; overs: string };
            pushEvent(
              "innings_end",
              `Innings ${String(msg.innings)} ended: ${summary.runs}/${summary.wickets} (${summary.overs}) · Target ${String(msg.target)}`,
            );
          } else if (type === "new_innings") {
            pushEvent("new_innings", `Innings 2 started · Target ${String(msg.target)}`);
            void fetchSnapshot();
          } else if (type === "match_end") {
            const winner = msg.winner as TeamSummary;
            const next = msg.nextMatchPreview as {
              seasonNumber: number;
              round: string;
              slot: number;
              toss: TossInfo;
            };
            pushEvent(
              "match_end",
              `${winner.shortName} won (${String(msg.resultSummary)}). Next: S${next.seasonNumber} ${next.round}${next.slot} (${next.toss.winnerName} chose ${next.toss.decision})`,
            );
            void fetchSnapshot();
          } else if (type === "match_reset") {
            const toss = msg.toss as TossInfo;
            pushEvent(
              "match_reset",
              `Cycle ${String(msg.cycle)} started: S${String(msg.seasonNumber)} ${String(msg.round)}${String(msg.slot)} · ${toss.winnerName} chose ${toss.decision}`,
            );
            void fetchSnapshot();
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => setWsState("error");
      ws.onclose = () => setWsState("closed");
    },
    [fetchSnapshot, pushEvent],
  );

  useEffect(() => {
    void fetchSnapshot();
    connectWs(0);
    return () => {
      wsRef.current?.close();
    };
  }, [connectWs, fetchSnapshot]);

  const isConnectedOrConnecting = wsState === "open" || wsState === "connecting";

  const handleToggleConnection = () => {
    if (isConnectedOrConnecting) {
      wsRef.current?.close();
      wsRef.current = null;
      setWsState("closed");
      pushEvent("ws", `Manually disconnected at seq=${lastSeqRef.current}`);
    } else {
      connectWs(lastSeqRef.current);
    }
  };

  const handleSimulate = async (scenario: string) => {
    if (!adminToken.trim()) {
      setAdminStatus("Paste an admin Bearer JWT first.");
      return;
    }
    setAdminStatus(`Sending ${scenario}...`);
    try {
      const res = await fetch("/api/matches/demo/simulate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken.trim()}`,
        },
        body: JSON.stringify({ scenario }),
      });
      const data = (await res.json()) as { balls?: BallEvent[]; error?: string };
      if (!res.ok) {
        setAdminStatus(`HTTP ${res.status}: ${data.error ?? "Failed"}`);
        return;
      }
      setAdminStatus(`OK (${scenario}): emitted ${data.balls?.length ?? 0} ball(s)`);
    } catch (err) {
      setAdminStatus(`Network error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const wsColor =
    wsState === "open"
      ? "#22c55e"
      : wsState === "connecting"
        ? "#f59e0b"
        : "#ef4444";

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <span>Simulator Test Viewer</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <span
            className="live-pill"
            style={{
              background: `${wsColor}22`,
              color: wsColor,
              borderColor: `${wsColor}55`,
            }}
          >
            WS: {wsState} · seq {lastSeq}
          </span>
          <button
            type="button"
            onClick={handleToggleConnection}
            style={{
              background: "var(--surface-subtle)",
              color: "var(--text-primary)",
              border: "1.5px solid var(--outline)",
              borderRadius: "0.45rem",
              padding: "0.25rem 0.55rem",
              fontSize: "0.75rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {isConnectedOrConnecting ? "Disconnect" : `Reconnect (since=${lastSeq})`}
          </button>
        </div>
      </header>

      <main className="main-content" aria-live="polite">
        {/* Live Match & Scoreboard */}
        <section className="card" aria-label="Live match scoreboard">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.75rem" }}>
            <div>
              <p className="muted" style={{ fontSize: "0.78rem" }}>
                {match?.tournament
                  ? `${match.tournament.seasonLabel} · ${match.tournament.round ?? ""}${match.tournament.slot ?? ""} · Cycle ${match.cycle}`
                  : "Loading match..."}
              </p>
              <h1 style={{ fontSize: "1.1rem", marginTop: "0.1rem" }}>
                {match?.title ?? "demo"}
              </h1>
              {match?.toss && (
                <p className="muted" style={{ fontSize: "0.8rem", marginTop: "0.15rem" }}>
                  Toss: {match.toss.winnerName} chose to {match.toss.decision}
                </p>
              )}
            </div>
            <div style={{ textAlign: "right", minWidth: "110px" }}>
              <p className="score-value">
                {scorecard ? `${scorecard.runs}/${scorecard.wickets}` : "—"}
              </p>
              <p className="muted" style={{ fontSize: "0.8rem" }}>
                {scorecard ? `${scorecard.overs} ov · CRR ${scorecard.runRate.toFixed(2)}` : "0.0 ov"}
              </p>
              {scorecard?.target !== null && scorecard?.target !== undefined && (
                <p style={{ fontSize: "0.78rem", color: "var(--result-fg)", fontWeight: 700 }}>
                  Target: {scorecard.target}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* Tournament Bracket Strip */}
        {season && (
          <section className="card" aria-label="Tournament bracket">
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.5rem" }}>
              <h2 style={{ fontSize: "0.9rem" }}>{season.seasonLabel} Bracket</h2>
              <span className="muted" style={{ fontSize: "0.75rem" }}>
                {season.championTeamName ? `Champion: ${season.championTeamName}` : season.status}
              </span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "0.4rem" }}>
              {season.fixtures.map((f) => (
                <div
                  key={f.id}
                  style={{
                    background: "var(--surface-subtle)",
                    border: `1.5px solid ${f.status === "live" ? "var(--accent)" : "var(--outline)"}`,
                    borderRadius: "0.5rem",
                    padding: "0.4rem 0.55rem",
                    fontSize: "0.75rem",
                    color: "var(--text-primary)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.15rem" }}>
                    <strong>
                      {f.round}
                      {f.slot}
                    </strong>
                    <span className="muted" style={{ fontSize: "0.68rem" }}>
                      {f.status}
                    </span>
                  </div>
                  <div>
                    {f.teamA.shortName} vs {f.teamB.shortName}
                  </div>
                  {f.resultSummary && (
                    <div className="muted" style={{ fontSize: "0.68rem", marginTop: "0.1rem" }}>
                      {f.resultSummary}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Admin Step Controls (Optional Test Tool) */}
        <section className="card" aria-label="Admin simulate controls">
          <details>
            <summary style={{ cursor: "pointer", fontSize: "0.88rem", fontWeight: 600 }}>
              Admin Step Controls (`POST /api/matches/demo/simulate`)
            </summary>
            <div style={{ marginTop: "0.65rem", display: "flex", flexDirection: "column", gap: "0.5rem" }}>
              <input
                type="password"
                placeholder="Paste admin Bearer JWT"
                value={adminToken}
                onChange={(e) => setAdminToken(e.target.value)}
                aria-label="Admin Bearer JWT"
                style={{
                  width: "100%",
                  background: "var(--surface)",
                  color: "var(--text-primary)",
                  border: "1.5px solid var(--outline)",
                  borderRadius: "0.45rem",
                  padding: "0.45rem 0.6rem",
                  fontSize: "0.8rem",
                }}
              />
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem" }}>
                {SCENARIOS.map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => void handleSimulate(sc)}
                    style={{
                      background: "var(--surface-subtle)",
                      color: "var(--text-primary)",
                      border: "1.5px solid var(--outline)",
                      borderRadius: "0.4rem",
                      padding: "0.3rem 0.55rem",
                      fontSize: "0.75rem",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {sc}
                  </button>
                ))}
              </div>
              {adminStatus && (
                <p className="muted" style={{ fontSize: "0.75rem" }}>
                  {adminStatus}
                </p>
              )}
            </div>
          </details>
        </section>

        {/* Live Ball-by-Ball Feed */}
        <section className="card" aria-label="Live ball-by-ball feed">
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.55rem" }}>
            <h2 style={{ fontSize: "0.95rem" }}>Live Balls (latest {balls.length})</h2>
            <span className="muted" style={{ fontSize: "0.75rem" }}>
              Test view only
            </span>
          </div>

          {balls.length === 0 ? (
            <p className="muted">Waiting for balls on `/ws?matchId=demo`...</p>
          ) : (
            <ul style={{ listStyle: "none", display: "flex", flexDirection: "column", gap: "0.45rem" }}>
              {balls.map((ball) => {
                const badge = badgeForBall(ball);
                return (
                  <li
                    key={ball.seq}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "46px 1fr",
                      gap: "0.6rem",
                      alignItems: "start",
                      padding: "0.5rem 0.6rem",
                      background: "var(--surface-subtle)",
                      border: "1.5px solid var(--outline)",
                      borderRadius: "0.5rem",
                    }}
                  >
                    <div style={{ textAlign: "center" }}>
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          minWidth: "36px",
                          padding: "0.18rem 0.35rem",
                          borderRadius: "0.4rem",
                          fontWeight: 800,
                          fontSize: "0.78rem",
                          background: badge.bg,
                          color: badge.color,
                          border: `1.5px solid ${badge.border}`,
                        }}
                      >
                        {badge.label}
                      </div>
                      <div className="muted" style={{ fontSize: "0.68rem", marginTop: "0.15rem" }}>
                        #{ball.seq}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: "0.82rem", fontWeight: 600 }}>
                        {ball.overNum}.{ball.ballInOver} · {ball.batter.name} vs {ball.bowler.name}
                        <span className="muted" style={{ fontWeight: 400, marginLeft: "0.35rem", fontSize: "0.72rem" }}>
                          (C{ball.cycle} I{ball.innings}
                          {ball.scorecard ? ` · ${ball.scorecard.runs}/${ball.scorecard.wickets} in ${ball.scorecard.overs}` : ""})
                        </span>
                      </div>
                      <div className="muted" style={{ fontSize: "0.78rem", marginTop: "0.15rem" }}>
                        {ball.commentary ? (
                          <>
                            {ball.commentary}{" "}
                            <span style={{ fontSize: "0.68rem", opacity: 0.8 }}>
                              [{ball.commentarySrc ?? "patch"}]
                            </span>
                          </>
                        ) : (
                          <span style={{ fontStyle: "italic", opacity: 0.7 }}>
                            Waiting for async commentary patch...
                          </span>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Lifecycle Event Log */}
        {events.length > 0 && (
          <section className="card" aria-label="Lifecycle events">
            <h2 style={{ fontSize: "0.9rem", marginBottom: "0.4rem" }}>Lifecycle Events</h2>
            <ul style={{ listStyle: "none", display: "flex", flexDirection: "column", gap: "0.25rem", fontSize: "0.75rem" }}>
              {events.map((evt) => (
                <li key={evt.id} className="muted">
                  <strong style={{ color: "var(--text-primary)" }}>[{evt.time}] {evt.type}:</strong>{" "}
                  {evt.summary}
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
