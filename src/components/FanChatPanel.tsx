"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { TOKEN_STORAGE_KEY } from "@/components/AuthBar";
import { useMatchLive } from "@/components/MatchLiveProvider";

type ChatScope = "tournament" | "match";

interface ChatMessageItem {
  id: string;
  matchId: string;
  tournamentId: string | null;
  cycle: number;
  round: "QF" | "SF" | "FINAL" | null;
  slot: number | null;
  matchLabel: string | null;
  userId: string;
  userName: string;
  userRole: "fan" | "admin";
  text: string;
  createdAt: string;
}

interface DividerItem {
  kind: "divider";
  id: string;
  label: string;
}

interface MessageRow {
  kind: "message";
  id: string;
  msg: ChatMessageItem;
}

type TimelineItem = DividerItem | MessageRow;

interface RejectionNotice {
  category: string;
  reason: string;
  source: string;
  strikeCount?: number;
}

const MAX_TEXT_LENGTH = 280;

function formatSourceLabel(source: string): string {
  if (source === "rules") return "Rules";
  if (source === "cloudflare_clef" || source === "openrouter_decisions") return "AI Decision";
  if (source === "openai_moderation") return "AI Moderation";
  return "Fallback";
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function buildTimeline(
  messages: ChatMessageItem[],
  liveTransitions: Array<{ cycle: number; label: string }>,
): TimelineItem[] {
  const items: TimelineItem[] = [];
  let prevCycle: number | null = null;
  const shownCycles = new Set<number>();

  for (const msg of messages) {
    if (prevCycle !== null && msg.cycle !== prevCycle) {
      const label = msg.matchLabel
        ? `${msg.matchLabel} started`
        : `Match cycle #${msg.cycle} started`;
      items.push({ kind: "divider", id: `div-${msg.cycle}-${msg.id}`, label });
      shownCycles.add(msg.cycle);
    } else if (prevCycle === null) {
      shownCycles.add(msg.cycle);
    }
    items.push({ kind: "message", id: msg.id, msg });
    prevCycle = msg.cycle;
  }

  for (const t of liveTransitions) {
    if (!shownCycles.has(t.cycle)) {
      items.push({ kind: "divider", id: `live-div-${t.cycle}`, label: t.label });
    }
  }

  return items;
}

export function FanChatPanel({ matchId = "demo" }: { matchId?: string }) {
  const { wsStatus, subscribeEvents } = useMatchLive();

  const [token, setToken] = useState<string | null>(null);
  const [scope, setScope] = useState<ChatScope>("tournament");
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [liveTransitions, setLiveTransitions] = useState<Array<{ cycle: number; label: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [rejection, setRejection] = useState<RejectionNotice | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const prevWsStatusRef = useRef(wsStatus);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  // Keep auth token synced with AuthBar sign-out and other tabs
  useEffect(() => {
    const readToken = () => {
      if (typeof window === "undefined") return;
      const next = window.localStorage.getItem(TOKEN_STORAGE_KEY);
      setToken(next);
      if (!next) setBlockedReason(null);
    };
    readToken();
    window.addEventListener("krikbuzz-auth-change", readToken);
    window.addEventListener("storage", readToken);
    return () => {
      window.removeEventListener("krikbuzz-auth-change", readToken);
      window.removeEventListener("storage", readToken);
    };
  }, []);

  // Countdown timer for HTTP 429 Retry-After
  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = setInterval(() => {
      setRetryAfter((curr) => (curr <= 1 ? 0 : curr - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAfter]);

  const fetchHistory = useCallback(
    async (targetScope: ChatScope) => {
      setLoadError(null);
      try {
        const res = await fetch(
          `/api/matches/${encodeURIComponent(matchId)}/chat?scope=${targetScope}&limit=100`,
        );
        if (!res.ok) {
          throw new Error(`Could not load chat (${res.status})`);
        }
        const data = (await res.json()) as { messages?: ChatMessageItem[] };
        setMessages(data.messages ?? []);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "Could not load chat.");
      } finally {
        setLoading(false);
      }
    },
    [matchId],
  );

  useEffect(() => {
    setLoading(true);
    void fetchHistory(scope);
  }, [scope, fetchHistory]);

  // Re-sync missed chat messages whenever the shared WS reconnects to open
  useEffect(() => {
    const prev = prevWsStatusRef.current;
    prevWsStatusRef.current = wsStatus;
    if (wsStatus === "open" && prev !== "open" && prev !== "connecting") {
      void fetchHistory(scopeRef.current);
    }
  }, [wsStatus, fetchHistory]);

  // Listen to live chat_message & match_reset events over the single shared WebSocket
  useEffect(() => {
    return subscribeEvents((evt) => {
      if (evt.type === "chat_message") {
        const incoming = evt.message as ChatMessageItem | undefined;
        if (!incoming || !incoming.id) return;
        setMessages((prev) => {
          if (prev.some((m) => m.id === incoming.id)) return prev;
          return [...prev, incoming].slice(-200);
        });
      } else if (evt.type === "match_reset") {
        const cycle = typeof evt.cycle === "number" ? evt.cycle : 0;
        const teamA = evt.teamA as { shortName?: string } | undefined;
        const teamB = evt.teamB as { shortName?: string } | undefined;
        const round = typeof evt.round === "string" ? evt.round : null;
        const slot = typeof evt.slot === "number" ? evt.slot : null;
        const tag = round === "FINAL" ? "FINAL" : round && slot ? `${round}${slot}` : "";
        const matchup =
          teamA?.shortName && teamB?.shortName
            ? `${teamA.shortName} vs ${teamB.shortName}`
            : `Match #${cycle}`;
        const label = tag ? `${tag}: ${matchup} started` : `${matchup} started`;
        if (cycle > 0) {
          setLiveTransitions((prev) =>
            prev.some((t) => t.cycle === cycle)
              ? prev
              : [...prev.slice(-8), { cycle, label }],
          );
        }
        if (scopeRef.current === "match") {
          setMessages([]);
        }
      }
    });
  }, [subscribeEvents]);

  // Auto-scroll when user is near the bottom
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, liveTransitions]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distance < 80;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || submitting || blockedReason || retryAfter > 0) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_TEXT_LENGTH) {
      setSendError(`Keep messages under ${MAX_TEXT_LENGTH} characters.`);
      return;
    }

    setSubmitting(true);
    setRejection(null);
    setSendError(null);

    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: trimmed }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        message?: ChatMessageItem;
        error?: string;
        code?: string;
        category?: string;
        reason?: string;
        source?: string;
        strikeCount?: number;
        retryAfterSeconds?: number;
      };

      if (res.status === 401) {
        if (typeof window !== "undefined") {
          window.localStorage.removeItem(TOKEN_STORAGE_KEY);
          window.dispatchEvent(new Event("krikbuzz-auth-change"));
        }
        setToken(null);
        setSendError("Session expired. Please sign in again.");
        return;
      }

      if (res.status === 403 && body.code === "ACCOUNT_BLOCKED") {
        setBlockedReason(body.error || "Your account has been suspended.");
        return;
      }

      if (res.status === 429) {
        const wait =
          typeof body.retryAfterSeconds === "number" && body.retryAfterSeconds > 0
            ? body.retryAfterSeconds
            : Number(res.headers.get("retry-after")) || 5;
        setRetryAfter(wait);
        setSendError(`Rate limit reached (5 msgs / 10s). Retry in ${wait}s.`);
        return;
      }

      if (res.status === 422) {
        setRejection({
          category: body.category || "policy_violation",
          reason: body.reason || body.error || "Message blocked by moderation.",
          source: body.source || "rules",
          strikeCount: body.strikeCount,
        });
        return;
      }

      if (!res.ok) {
        setSendError(body.error || `Failed to send (${res.status}).`);
        return;
      }

      if (body.message) {
        setMessages((prev) =>
          prev.some((m) => m.id === body.message!.id)
            ? prev
            : [...prev, body.message!].slice(-200),
        );
      }
      setText("");
      stickToBottomRef.current = true;
    } catch {
      setSendError("Network error while sending message. Please retry.");
    } finally {
      setSubmitting(false);
    }
  };

  const timeline = buildTimeline(messages, liveTransitions);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "0.5rem",
          flexWrap: "wrap",
        }}
      >
        <div>
          <h2 style={{ fontSize: "1rem", marginBottom: "0.15rem" }}>Fan Chat</h2>
          <p className="muted" style={{ fontSize: "0.78rem" }}>
            {scope === "tournament"
              ? "Continuous tournament room · 5 msgs / 10s"
              : "Current match only · 5 msgs / 10s"}
          </p>
        </div>

        <div style={{ display: "flex", gap: "0.35rem" }} role="group" aria-label="Chat room scope">
          <button
            type="button"
            className={scope === "tournament" ? "pill-btn pill-btn-active" : "pill-btn"}
            onClick={() => setScope("tournament")}
            aria-pressed={scope === "tournament"}
          >
            Tournament
          </button>
          <button
            type="button"
            className={scope === "match" ? "pill-btn pill-btn-active" : "pill-btn"}
            onClick={() => setScope("match")}
            aria-pressed={scope === "match"}
          >
            This Match
          </button>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          style={{
            padding: "0.6rem 0.75rem",
            borderRadius: "0.5rem",
            border: "1px solid rgba(248, 113, 113, 0.4)",
            background: "rgba(127, 29, 29, 0.25)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.5rem",
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: "0.82rem", color: "#fca5a5" }}>{loadError}</span>
          <button type="button" className="mini-btn" onClick={() => void fetchHistory(scope)}>
            Retry
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-label="Live fan chat messages"
        style={{
          maxHeight: "340px",
          minHeight: "180px",
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          gap: "0.5rem",
          padding: "0.6rem",
          borderRadius: "0.65rem",
          background: "var(--surface-elevated)",
          border: "1px solid var(--border)",
        }}
      >
        {loading ? (
          <p className="muted" style={{ fontSize: "0.84rem" }}>
            Loading fan chat…
          </p>
        ) : timeline.length === 0 ? (
          <p className="muted" style={{ fontSize: "0.84rem" }}>
            No messages yet. Kick off the match banter!
          </p>
        ) : (
          timeline.map((item) =>
            item.kind === "divider" ? (
              <div
                key={item.id}
                style={{
                  textAlign: "center",
                  margin: "0.2rem 0",
                }}
              >
                <span
                  className="status-pill"
                  style={{ fontSize: "0.72rem", opacity: 0.9 }}
                >
                  — {item.label} —
                </span>
              </div>
            ) : (
              <div
                key={item.id}
                style={{
                  padding: "0.45rem 0.65rem",
                  borderRadius: "0.55rem",
                  background: "var(--surface)",
                  border: "1px solid var(--border)",
                  overflowWrap: "anywhere",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "0.4rem",
                    marginBottom: "0.18rem",
                  }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: "0.35rem", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "0.82rem" }}>{item.msg.userName}</strong>
                    {item.msg.userRole === "admin" && (
                      <span
                        className="status-pill"
                        style={{
                          fontSize: "0.66rem",
                          padding: "0.1rem 0.35rem",
                          color: "#86efac",
                          borderColor: "rgba(34, 197, 94, 0.45)",
                        }}
                      >
                        Admin
                      </span>
                    )}
                    {item.msg.matchLabel && (
                      <span
                        className="status-pill"
                        style={{
                          fontSize: "0.64rem",
                          padding: "0.08rem 0.35rem",
                          opacity: 0.85,
                        }}
                      >
                        {item.msg.matchLabel}
                      </span>
                    )}
                  </span>
                  <span className="muted" style={{ fontSize: "0.7rem", flexShrink: 0 }}>
                    {formatTime(item.msg.createdAt)}
                  </span>
                </div>
                <p style={{ fontSize: "0.88rem", lineHeight: 1.35, margin: 0 }}>
                  {item.msg.text}
                </p>
              </div>
            ),
          )
        )}
      </div>

      {rejection && (
        <div
          role="alert"
          style={{
            padding: "0.6rem 0.75rem",
            borderRadius: "0.55rem",
            border: "1px solid rgba(248, 113, 113, 0.55)",
            background: "rgba(127, 29, 29, 0.3)",
            fontSize: "0.82rem",
            display: "flex",
            flexDirection: "column",
            gap: "0.2rem",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", flexWrap: "wrap" }}>
            <strong style={{ color: "#fca5a5" }}>
              Blocked · {rejection.category.replaceAll("_", " ")}
            </strong>
            <span className="status-pill" style={{ fontSize: "0.68rem" }}>
              {formatSourceLabel(rejection.source)}
            </span>
          </div>
          <span>{rejection.reason}</span>
          {rejection.strikeCount !== undefined && (
            <span className="muted" style={{ fontSize: "0.75rem", color: "#fecaca" }}>
              Strikes: {rejection.strikeCount} (flagged for review after 5) — repeated abuse may suspend your account.
            </span>
          )}
        </div>
      )}

      {sendError && !blockedReason && (
        <p role="alert" style={{ color: "#fca5a5", fontSize: "0.8rem", margin: 0 }}>
          {retryAfter > 0 ? `Rate limit reached. Retry in ${retryAfter}s.` : sendError}
        </p>
      )}

      {blockedReason ? (
        <div
          role="alert"
          style={{
            padding: "0.65rem 0.75rem",
            borderRadius: "0.55rem",
            border: "1px solid rgba(248, 113, 113, 0.5)",
            background: "rgba(127, 29, 29, 0.3)",
            fontSize: "0.84rem",
            color: "#fca5a5",
          }}
        >
          {blockedReason}
        </div>
      ) : !token ? (
        <div
          style={{
            padding: "0.65rem 0.75rem",
            borderRadius: "0.55rem",
            border: "1px solid var(--border)",
            background: "var(--surface-elevated)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            flexWrap: "wrap",
          }}
        >
          <span className="muted" style={{ fontSize: "0.82rem" }}>
            Sign in to join the live match chat.
          </span>
          <Link href="/login" className="mini-btn mini-btn-accent" style={{ textDecoration: "none" }}>
            Sign In
          </Link>
        </div>
      ) : (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}
        >
          <div style={{ display: "flex", gap: "0.45rem", alignItems: "stretch" }}>
            <input
              type="text"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (rejection) setRejection(null);
                if (sendError && retryAfter === 0) setSendError(null);
              }}
              maxLength={MAX_TEXT_LENGTH}
              placeholder="Share your reaction…"
              aria-label="Fan chat message"
              disabled={submitting}
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: "44px",
                padding: "0.55rem 0.75rem",
                borderRadius: "0.55rem",
                border: "1px solid var(--border)",
                background: "var(--surface-elevated)",
                color: "var(--text)",
                fontSize: "0.9rem",
              }}
            />
            <button
              type="submit"
              className="pill-btn pill-btn-active"
              disabled={submitting || !text.trim() || retryAfter > 0}
              style={{ minHeight: "44px", minWidth: "72px", flexShrink: 0 }}
            >
              {retryAfter > 0 ? `${retryAfter}s` : submitting ? "…" : "Send"}
            </button>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.72rem" }} className="muted">
            <span>AI-moderated · keep banter fun</span>
            <span>
              {text.length}/{MAX_TEXT_LENGTH}
            </span>
          </div>
        </form>
      )}
    </div>
  );
}
