"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

type TournamentRound = "QF" | "SF" | "FINAL";

interface TeamSummary {
  id: string;
  name: string;
  shortName: string;
}

interface TournamentFixture {
  id: string;
  tournamentId: string;
  round: TournamentRound;
  slot: number;
  status: "scheduled" | "live" | "completed";
  cycle: number | null;
  resultSummary: string | null;
  teamA: TeamSummary;
  teamB: TeamSummary;
}

interface TournamentRecord {
  id: string;
  seasonNumber: number;
  seasonLabel: string;
  status: "live" | "completed";
  championTeamName: string | null;
}

interface TournamentSeasonPayload extends TournamentRecord {
  fixtures: TournamentFixture[];
}

interface TournamentApiResponse {
  season: TournamentSeasonPayload | null;
  history: TournamentRecord[];
}

interface AskApiResponse {
  matchId: string;
  cycle: number;
  answer: string;
  refused: boolean;
  source: "llm" | "fallback";
  provider?: string;
  tool?: string;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  refused?: boolean;
  source?: "llm" | "fallback";
  provider?: string;
  cycle?: number;
  createdAt: string;
}

interface ChatThread {
  key: string;
  matchId: string;
  tournamentId: string | null;
  seasonNumber: number | null;
  round: TournamentRound | null;
  label: string;
  cycle: number | null;
  messages: ChatMessage[];
  updatedAt: string;
}

type StoredChats = Record<string, ChatThread>;

const STORAGE_KEY = "krikbuzz_ask_chats_v1";
const MAX_QUESTION_LENGTH = 300;
const MAX_MESSAGES_PER_THREAD = 30;
const ROUNDS: TournamentRound[] = ["QF", "SF", "FINAL"];
const QUICK_QUESTIONS = [
  "Top scorer?",
  "Best bowler so far?",
  "Last wicket?",
  "What is the required rate?",
];

function formatRoundLabel(round: TournamentRound): string {
  return round === "FINAL" ? "F" : round;
}

function makeThreadKey(
  matchId: string,
  tournamentId: string | null,
  cycle: number | null,
): string {
  return `${matchId}:${tournamentId ?? "live"}:${cycle ?? "current"}`;
}

function makeMatchLabel(
  teamA: string,
  teamB: string,
  seasonNumber: number | null,
  round: TournamentRound | null,
): string {
  const matchup = `${teamA} vs ${teamB}`;
  if (seasonNumber !== null && round !== null) {
    return `${matchup} · Season ${seasonNumber} - ${formatRoundLabel(round)}`;
  }
  if (seasonNumber !== null) {
    return `${matchup} · Season ${seasonNumber}`;
  }
  return matchup;
}

function loadStoredChats(): StoredChats {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as StoredChats)
      : {};
  } catch {
    return {};
  }
}

function saveStoredChats(chats: StoredChats): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(chats));
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

function pruneChatsByTournaments(
  chats: StoredChats,
  validTournamentIds: Set<string>,
): StoredChats {
  const next: StoredChats = {};
  for (const [key, thread] of Object.entries(chats)) {
    // Keep live/non-tournament threads; drop threads for pruned tournaments.
    if (thread.tournamentId === null || validTournamentIds.has(thread.tournamentId)) {
      next[key] = thread;
    }
  }
  return next;
}

export function AskMatchPanel({ matchId }: { matchId: string }) {
  const [chats, setChats] = useState<StoredChats>({});
  const [activeKey, setActiveKey] = useState<string>(() =>
    makeThreadKey(matchId, null, null),
  );
  const [seasons, setSeasons] = useState<TournamentRecord[]>([]);
  const [seasonCache, setSeasonCache] = useState<Record<string, TournamentFixture[]>>({});
  const [liveFixture, setLiveFixture] = useState<{
    tournamentId: string;
    seasonNumber: number;
    round: TournamentRound;
    label: string;
    cycle: number | null;
  } | null>(null);

  const [showPicker, setShowPicker] = useState(false);
  const [selectedTournamentId, setSelectedTournamentId] = useState<string>("");
  const [selectedRound, setSelectedRound] = useState<TournamentRound>("QF");
  const [loadingFixtures, setLoadingFixtures] = useState(false);

  const [question, setQuestion] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);

  const persistChats = useCallback((updater: (prev: StoredChats) => StoredChats) => {
    setChats((prev) => {
      const next = updater(prev);
      saveStoredChats(next);
      return next;
    });
  }, []);

  // Load chats from localStorage, fetch tournament list, and prune threads for removed tournaments.
  useEffect(() => {
    const initial = loadStoredChats();
    setChats(initial);

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/tournament");
        if (!res.ok) return;
        const data = (await res.json()) as TournamentApiResponse;
        if (cancelled) return;

        const allSeasons: TournamentRecord[] = [];
        const validIds = new Set<string>();
        const cacheUpdates: Record<string, TournamentFixture[]> = {};

        if (data.season) {
          allSeasons.push(data.season);
          validIds.add(data.season.id);
          cacheUpdates[data.season.id] = data.season.fixtures;

          const activeFix =
            data.season.fixtures.find((f) => f.status === "live") ??
            [...data.season.fixtures]
              .reverse()
              .find((f) => f.status === "completed" && f.cycle !== null) ??
            null;

          if (activeFix) {
            const label = makeMatchLabel(
              activeFix.teamA.shortName,
              activeFix.teamB.shortName,
              data.season.seasonNumber,
              activeFix.round,
            );
            const liveKey = makeThreadKey(matchId, data.season.id, activeFix.cycle);
            setLiveFixture({
              tournamentId: data.season.id,
              seasonNumber: data.season.seasonNumber,
              round: activeFix.round,
              label,
              cycle: activeFix.cycle,
            });
            setActiveKey((curr) =>
              curr === makeThreadKey(matchId, null, null) ? liveKey : curr,
            );
            setSelectedTournamentId((curr) => curr || data.season!.id);
          }
        }

        for (const h of data.history ?? []) {
          if (!validIds.has(h.id)) {
            allSeasons.push(h);
            validIds.add(h.id);
          }
        }

        allSeasons.sort((a, b) => b.seasonNumber - a.seasonNumber);
        setSeasons(allSeasons);
        setSeasonCache((prev) => ({ ...prev, ...cacheUpdates }));

        // Prune localStorage chats belonging to tournaments no longer retained.
        if (validIds.size > 0) {
          const pruned = pruneChatsByTournaments(initial, validIds);
          setChats(pruned);
          saveStoredChats(pruned);
        }
      } catch {
        // Keep panel usable even if tournament metadata fetch fails.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [matchId]);

  // Lazy-load fixtures for a selected past season.
  useEffect(() => {
    if (!showPicker || !selectedTournamentId || seasonCache[selectedTournamentId]) {
      return;
    }
    let cancelled = false;
    setLoadingFixtures(true);
    void (async () => {
      try {
        const res = await fetch(
          `/api/tournament?id=${encodeURIComponent(selectedTournamentId)}`,
        );
        if (!res.ok) return;
        const data = (await res.json()) as { season?: TournamentSeasonPayload | null };
        if (cancelled || !data.season) return;
        setSeasonCache((prev) => ({
          ...prev,
          [selectedTournamentId]: data.season!.fixtures,
        }));
      } catch {
        // Ignore transient fetch errors.
      } finally {
        if (!cancelled) setLoadingFixtures(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showPicker, selectedTournamentId, seasonCache]);

  const activeThread: ChatThread = useMemo(() => {
    const existing = chats[activeKey];
    if (existing) return existing;
    if (liveFixture && activeKey === makeThreadKey(matchId, liveFixture.tournamentId, liveFixture.cycle)) {
      return {
        key: activeKey,
        matchId,
        tournamentId: liveFixture.tournamentId,
        seasonNumber: liveFixture.seasonNumber,
        round: liveFixture.round,
        label: liveFixture.label,
        cycle: liveFixture.cycle,
        messages: [],
        updatedAt: new Date().toISOString(),
      };
    }
    return {
      key: activeKey,
      matchId,
      tournamentId: null,
      seasonNumber: null,
      round: null,
      label: "Current Live Match",
      cycle: null,
      messages: [],
      updatedAt: new Date().toISOString(),
    };
  }, [chats, activeKey, liveFixture, matchId]);

  const roundFixtures = useMemo(() => {
    const list = seasonCache[selectedTournamentId] ?? [];
    return list
      .filter((f) => f.round === selectedRound)
      .sort((a, b) => a.slot - b.slot);
  }, [seasonCache, selectedTournamentId, selectedRound]);

  const selectFixtureChat = (fixture: TournamentFixture) => {
    const season = seasons.find((s) => s.id === fixture.tournamentId);
    const label = makeMatchLabel(
      fixture.teamA.shortName,
      fixture.teamB.shortName,
      season?.seasonNumber ?? null,
      fixture.round,
    );
    const key = makeThreadKey(matchId, fixture.tournamentId, fixture.cycle);
    persistChats((prev) => {
      if (prev[key]) return prev;
      return {
        ...prev,
        [key]: {
          key,
          matchId,
          tournamentId: fixture.tournamentId,
          seasonNumber: season?.seasonNumber ?? null,
          round: fixture.round,
          label,
          cycle: fixture.cycle,
          messages: [],
          updatedAt: new Date().toISOString(),
        },
      };
    });
    setActiveKey(key);
    setShowPicker(false);
    setErrorMsg(null);
    setLastFailedQuestion(null);
  };

  const selectCurrentMatch = () => {
    const key = liveFixture
      ? makeThreadKey(matchId, liveFixture.tournamentId, liveFixture.cycle)
      : makeThreadKey(matchId, null, null);
    setActiveKey(key);
    setShowPicker(false);
    setErrorMsg(null);
    setLastFailedQuestion(null);
  };

  const sendQuestion = useCallback(
    async (rawText: string) => {
      const cleaned = rawText.trim();
      if (!cleaned || submitting) return;
      if (cleaned.length > MAX_QUESTION_LENGTH) {
        setErrorMsg(`Please keep questions under ${MAX_QUESTION_LENGTH} characters.`);
        return;
      }

      setSubmitting(true);
      setErrorMsg(null);
      setLastFailedQuestion(null);

      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: "user",
        text: cleaned,
        createdAt: new Date().toISOString(),
      };

      const threadSnapshot = activeThread;
      persistChats((prev) => {
        const curr = prev[threadSnapshot.key] ?? threadSnapshot;
        return {
          ...prev,
          [threadSnapshot.key]: {
            ...curr,
            messages: [...curr.messages, userMsg].slice(-MAX_MESSAGES_PER_THREAD),
            updatedAt: new Date().toISOString(),
          },
        };
      });
      setQuestion("");

      try {
        const payload: { question: string; cycle?: number } = { question: cleaned };
        if (threadSnapshot.cycle !== null) {
          payload.cycle = threadSnapshot.cycle;
        }
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        const token =
          typeof window !== "undefined"
            ? window.localStorage.getItem("krikbuzz_token")
            : null;
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }

        const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as {
            error?: string;
            reason?: string;
            strikeCount?: number;
            code?: string;
          };
          if (res.status === 422) {
            const strikeText =
              errBody.strikeCount !== undefined
                ? ` (Strikes: ${errBody.strikeCount} · flagged for review after 5)`
                : "";
            throw new Error(
              `${errBody.reason || errBody.error || "Question blocked by moderation."}${strikeText}`,
            );
          }
          if (res.status === 403 && errBody.code === "ACCOUNT_BLOCKED") {
            throw new Error(errBody.error || "Your account has been suspended.");
          }
          throw new Error(
            errBody.error ||
              (res.status === 429
                ? "Too many questions. Please wait a moment and retry."
                : `Request failed (${res.status})`),
          );
        }
        const data = (await res.json()) as AskApiResponse;
        const botMsg: ChatMessage = {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: data.answer,
          refused: data.refused,
          source: data.source,
          provider: data.provider,
          cycle: data.cycle,
          createdAt: new Date().toISOString(),
        };
        persistChats((prev) => {
          const curr = prev[threadSnapshot.key] ?? threadSnapshot;
          return {
            ...prev,
            [threadSnapshot.key]: {
              ...curr,
              cycle: curr.cycle ?? data.cycle,
              messages: [...curr.messages, botMsg].slice(-MAX_MESSAGES_PER_THREAD),
              updatedAt: new Date().toISOString(),
            },
          };
        });
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : "Could not reach Ask AI. Please retry.",
        );
        setLastFailedQuestion(cleaned);
      } finally {
        setSubmitting(false);
      }
    },
    [activeThread, matchId, persistChats, submitting],
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendQuestion(question);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: "0.5rem",
          flexWrap: "wrap",
        }}
      >
        <div>
          <h2 style={{ fontSize: "1rem", marginBottom: "0.2rem" }}>Ask the Match</h2>
          <p className="muted" style={{ fontSize: "0.8rem" }}>
            {activeThread.label}
            {activeThread.cycle !== null ? ` · Cycle #${activeThread.cycle}` : ""}
          </p>
        </div>
        <div style={{ display: "flex", gap: "0.4rem" }}>
          <button
            type="button"
            className="tab-btn"
            style={{ fontSize: "0.75rem", padding: "0.3rem 0.6rem" }}
            onClick={selectCurrentMatch}
          >
            Current match
          </button>
          <button
            type="button"
            className="tab-btn"
            style={{ fontSize: "0.75rem", padding: "0.3rem 0.6rem" }}
            onClick={() => setShowPicker((v) => !v)}
          >
            {showPicker ? "Close selector" : "Select past match"}
          </button>
        </div>
      </div>

      {showPicker && (
        <div
          className="card"
          style={{
            padding: "0.65rem",
            display: "flex",
            flexDirection: "column",
            gap: "0.5rem",
          }}
        >
          <label className="muted" style={{ fontSize: "0.78rem" }}>
            Season
            <select
              value={selectedTournamentId}
              onChange={(e) => setSelectedTournamentId(e.target.value)}
              style={{
                display: "block",
                width: "100%",
                marginTop: "0.25rem",
                padding: "0.4rem",
                borderRadius: "6px",
              }}
            >
              {seasons.length === 0 && <option value="">No tournaments loaded</option>}
              {seasons.map((s) => (
                <option key={s.id} value={s.id}>
                  Season {s.seasonNumber} ({s.status})
                </option>
              ))}
            </select>
          </label>

          <div style={{ display: "flex", gap: "0.4rem" }}>
            {ROUNDS.map((round) => (
              <button
                key={round}
                type="button"
                className="tab-btn"
                aria-pressed={selectedRound === round}
                style={{
                  flex: 1,
                  fontSize: "0.78rem",
                  padding: "0.3rem",
                  fontWeight: selectedRound === round ? 700 : 400,
                }}
                onClick={() => setSelectedRound(round)}
              >
                {formatRoundLabel(round)}
              </button>
            ))}
          </div>

          {loadingFixtures && (
            <p className="muted" style={{ fontSize: "0.78rem" }}>
              Loading {formatRoundLabel(selectedRound)} pairings…
            </p>
          )}
          {!loadingFixtures && roundFixtures.length === 0 && (
            <p className="muted" style={{ fontSize: "0.78rem" }}>
              No fixtures found for this round.
            </p>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {roundFixtures.map((fixture) => (
              <button
                key={fixture.id}
                type="button"
                className="tab-btn"
                style={{
                  textAlign: "left",
                  padding: "0.45rem 0.6rem",
                  fontSize: "0.8rem",
                }}
                onClick={() => selectFixtureChat(fixture)}
              >
                <strong>
                  {fixture.teamA.shortName} vs {fixture.teamB.shortName}
                </strong>{" "}
                <span className="muted">
                  ({fixture.status}
                  {fixture.cycle !== null ? ` · #${fixture.cycle}` : ""})
                </span>
                {fixture.resultSummary && (
                  <div className="muted" style={{ fontSize: "0.72rem" }}>
                    {fixture.resultSummary}
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem" }}>
        {QUICK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            className="tab-btn"
            disabled={submitting}
            style={{ fontSize: "0.75rem", padding: "0.28rem 0.55rem" }}
            onClick={() => void sendQuestion(q)}
          >
            {q}
          </button>
        ))}
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "0.5rem",
          maxHeight: "260px",
          overflowY: "auto",
        }}
        aria-live="polite"
      >
        {activeThread.messages.length === 0 && (
          <p className="muted" style={{ fontSize: "0.82rem" }}>
            Ask about score, top scorer, best bowler, last wicket, or a specific over.
            Answers are strictly grounded in stored deliveries for this match.
          </p>
        )}
        {activeThread.messages.map((msg) => (
          <div
            key={msg.id}
            className="card"
            style={{
              padding: "0.55rem 0.7rem",
              alignSelf: msg.role === "user" ? "flex-end" : "flex-start",
              maxWidth: "92%",
            }}
          >
            <p style={{ fontSize: "0.85rem", margin: 0 }}>{msg.text}</p>
            {msg.role === "assistant" && (
              <p className="muted" style={{ fontSize: "0.7rem", marginTop: "0.3rem" }}>
                {msg.refused ? "Refused · Not in match data" : "Grounded"}
                {msg.cycle !== undefined ? ` · Cycle #${msg.cycle}` : ""}
                {msg.source === "llm" && msg.provider ? ` · ${msg.provider}` : ""}
                {msg.source === "fallback" ? " · fallback" : ""}
              </p>
            )}
          </div>
        ))}
      </div>

      {errorMsg && (
        <div
          role="alert"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.5rem",
            fontSize: "0.78rem",
          }}
        >
          <span className="muted">{errorMsg}</span>
          {lastFailedQuestion && (
            <button
              type="button"
              className="tab-btn"
              style={{ fontSize: "0.75rem", padding: "0.2rem 0.5rem" }}
              onClick={() => void sendQuestion(lastFailedQuestion)}
            >
              Retry
            </button>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ display: "flex", gap: "0.4rem" }}>
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={MAX_QUESTION_LENGTH}
          placeholder="Ask about this match..."
          aria-label="Ask a question about this match"
          disabled={submitting}
          style={{
            flex: 1,
            padding: "0.5rem 0.65rem",
            borderRadius: "6px",
            minWidth: 0,
          }}
        />
        <button
          type="submit"
          className="tab-btn"
          disabled={submitting || !question.trim()}
          style={{ padding: "0.5rem 0.85rem", fontWeight: 600 }}
        >
          {submitting ? "Asking…" : "Ask"}
        </button>
      </form>
    </div>
  );
}
