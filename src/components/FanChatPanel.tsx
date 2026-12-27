"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { TOKEN_STORAGE_KEY } from "@/components/AuthBar";
import { useMatchLive } from "@/components/MatchLiveProvider";
import styles from "./FanChatPanel.module.css";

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
const PREVIEW_MESSAGE =
  "Fan Chat preview — live chat endpoint will activate once moderation backend is deployed";

function formatSourceLabel(source: string): string {
  if (source === "rules") return "Rule filter";
  if (source === "cloudflare_clef" || source === "openrouter_decisions") return "AI Decision";
  if (source === "openai_moderation") return "AI Moderation";
  return "Fallback";
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

function buildTimeline(
  messages: ChatMessageItem[],
  liveTransitions: Array<{ cycle: number; label: string }>,
  scope: ChatScope,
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

  if (scope === "tournament") {
    const minVisibleCycle =
      messages.length > 0 ? Math.min(...messages.map((m) => m.cycle)) : 0;
    for (const t of liveTransitions) {
      if (t.cycle >= minVisibleCycle && !shownCycles.has(t.cycle)) {
        items.push({ kind: "divider", id: `live-div-${t.cycle}`, label: t.label });
      }
    }
  }

  return items;
}

function decodeTokenUserId(token: string | null): string | null {
  if (!token) return null;
  try {
    const parts = token.split(".");
    if (parts.length < 2) return null;
    const base64 = parts[1].replaceAll("-", "+").replaceAll("_", "/");
    const json = atob(base64);
    const payload = JSON.parse(json) as { sub?: unknown; userId?: unknown };
    if (typeof payload.sub === "string" && payload.sub.length > 0) return payload.sub;
    if (typeof payload.userId === "string" && payload.userId.length > 0) return payload.userId;
    return null;
  } catch {
    return null;
  }
}

export function FanChatPanel({ matchId = "demo" }: { matchId?: string }) {
  const { wsStatus, subscribeEvents } = useMatchLive();

  const [token, setToken] = useState<string | null>(null);
  const [scope, setScope] = useState<ChatScope>("tournament");
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [liveTransitions, setLiveTransitions] = useState<Array<{ cycle: number; label: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState(false);

  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [rejection, setRejection] = useState<RejectionNotice | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState(0);
  const [showRules, setShowRules] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const prevWsStatusRef = useRef(wsStatus);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const historyReqGenRef = useRef(0);
  const pendingLiveRef = useRef<ChatMessageItem[]>([]);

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

  // Close Community Rules modal on Escape
  useEffect(() => {
    if (!showRules) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowRules(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showRules]);

  const fetchHistory = useCallback(
    async (targetScope: ChatScope) => {
      const reqGen = ++historyReqGenRef.current;
      pendingLiveRef.current = [];
      setLoadError(null);
      try {
        const res = await fetch(
          `/api/matches/${encodeURIComponent(matchId)}/chat?scope=${targetScope}&limit=100`,
        );
        if (reqGen !== historyReqGenRef.current) return;
        if (res.status === 501) {
          setPreviewMode(true);
          setMessages([]);
          setLoadError(null);
          return;
        }
        if (res.status === 404) {
          setPreviewMode(false);
          setMessages([]);
          setLoadError("Chat is unavailable for this match.");
          return;
        }
        if (!res.ok) {
          throw new Error("Could not load chat right now. Please retry.");
        }
        const data = (await res.json()) as { messages?: ChatMessageItem[] };
        if (reqGen !== historyReqGenRef.current) return;
        const snapshot = data.messages ?? [];
        const buffered = pendingLiveRef.current;
        pendingLiveRef.current = [];
        setPreviewMode(false);
        setMessages(() => {
          const seen = new Set<string>();
          const merged: ChatMessageItem[] = [];
          for (const msg of [...snapshot, ...buffered]) {
            if (!msg.id || seen.has(msg.id)) continue;
            seen.add(msg.id);
            merged.push(msg);
          }
          return merged.slice(-200);
        });
      } catch (err) {
        if (reqGen !== historyReqGenRef.current) return;
        setLoadError(err instanceof Error ? err.message : "Could not load chat.");
      } finally {
        if (reqGen === historyReqGenRef.current) {
          setLoading(false);
        }
      }
    },
    [matchId],
  );

  useEffect(() => {
    setLoading(true);
    void fetchHistory(scope);
    return () => {
      historyReqGenRef.current += 1;
    };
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
        setPreviewMode(false);
        if (!pendingLiveRef.current.some((m) => m.id === incoming.id)) {
          pendingLiveRef.current = [...pendingLiveRef.current, incoming].slice(-100);
        }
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
          historyReqGenRef.current += 1;
          pendingLiveRef.current = [];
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
    if (!token || submitting || blockedReason || retryAfter > 0 || previewMode) return;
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

      if (res.status === 501) {
        setPreviewMode(true);
        setSendError(null);
        return;
      }
      if (res.status === 404) {
        setSendError("Chat is unavailable for this match.");
        return;
      }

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
        setSendError(
          res.status >= 500
            ? "Could not send message right now. Please retry."
            : body.error || "Could not send message. Please retry.",
        );
        return;
      }

      if (body.message) {
        const sentMsg = body.message;
        if (!pendingLiveRef.current.some((m) => m.id === sentMsg.id)) {
          pendingLiveRef.current = [...pendingLiveRef.current, sentMsg].slice(-100);
        }
        setMessages((prev) =>
          prev.some((m) => m.id === sentMsg.id)
            ? prev
            : [...prev, sentMsg].slice(-200),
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

  const timeline = buildTimeline(messages, liveTransitions, scope);
  const currentUserId = decodeTokenUserId(token);
  const statusDotClass =
    wsStatus === "open"
      ? styles.statusOpen
      : wsStatus === "offline"
        ? styles.statusOffline
        : styles.statusPending;
  const statusLabel =
    wsStatus === "open"
      ? "Live connection"
      : wsStatus === "offline"
        ? "Offline"
        : "Connecting";
  const charCountClass =
    text.length >= MAX_TEXT_LENGTH
      ? `${styles.charCount} ${styles.charCountLimit}`
      : text.length >= MAX_TEXT_LENGTH - 30
        ? `${styles.charCount} ${styles.charCountNear}`
        : styles.charCount;

  return (
    <section className={styles.panel} aria-label="Fan Chat">
      <div className={styles.header}>
        <div className={styles.headerMeta}>
          <div className={styles.titleRow}>
            <span
              className={`${styles.statusDot} ${statusDotClass}`}
              title={statusLabel}
              aria-label={statusLabel}
            />
            <h2 className={styles.title}>Fan Chat</h2>
            <span className={styles.countPill} aria-label={`${messages.length} messages`}>
              {messages.length}
            </span>
          </div>
          <p className={styles.subtitle}>
            {scope === "tournament"
              ? "Continuous tournament room · 5 msgs / 10s"
              : "Current match only · 5 msgs / 10s"}
          </p>
        </div>

        <div className={styles.scopeToggle} role="group" aria-label="Chat room scope">
          <button
            type="button"
            className={`${styles.scopeBtn} ${scope === "tournament" ? styles.scopeBtnActive : ""}`}
            onClick={() => setScope("tournament")}
            aria-pressed={scope === "tournament"}
          >
            Tournament
          </button>
          <button
            type="button"
            className={`${styles.scopeBtn} ${scope === "match" ? styles.scopeBtnActive : ""}`}
            onClick={() => setScope("match")}
            aria-pressed={scope === "match"}
          >
            This Match
          </button>
        </div>
      </div>

      {previewMode && (
        <div className={styles.previewBanner} role="status">
          <span className={styles.previewBadge}>Preview</span>
          <span>{PREVIEW_MESSAGE}</span>
        </div>
      )}

      {loadError && !previewMode && (
        <div className={styles.loadError} role="alert">
          <span>{loadError}</span>
          <button type="button" className={styles.retryBtn} onClick={() => void fetchHistory(scope)}>
            Retry
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={styles.feed}
        role="log"
        aria-live="polite"
        aria-label="Live fan chat messages"
      >
        {loading ? (
          <p className={styles.feedEmpty}>Loading fan chat…</p>
        ) : timeline.length === 0 ? (
          <p className={styles.feedEmpty}>
            {previewMode
              ? `No live messages in the ${scope === "tournament" ? "Tournament" : "This Match"} room yet. Switch rooms above to preview both scopes.`
              : "No messages yet. Kick off the match banter!"}
          </p>
        ) : (
          timeline.map((item) => {
            if (item.kind === "divider") {
              return (
                <div key={item.id} className={styles.divider}>
                  <span className={styles.dividerLabel}>{item.label}</span>
                </div>
              );
            }
            const isOwn = Boolean(currentUserId && item.msg.userId === currentUserId);
            const isAdmin = item.msg.userRole === "admin";
            const rowClasses = [
              styles.messageRow,
              isOwn ? styles.messageRowOwn : "",
              isAdmin ? styles.messageRowAdmin : "",
            ]
              .filter(Boolean)
              .join(" ");
            const avatarClasses = [
              styles.avatar,
              isAdmin ? styles.avatarAdmin : isOwn ? styles.avatarOwn : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <article key={item.id} className={rowClasses}>
                <div className={avatarClasses} aria-hidden="true">
                  {getInitials(item.msg.userName)}
                </div>
                <div className={styles.messageBody}>
                  <div className={styles.messageHeader}>
                    <span className={styles.authorGroup}>
                      <strong className={styles.authorName} title={item.msg.userName}>
                        {item.msg.userName}
                      </strong>
                      {isAdmin && <span className={styles.adminBadge}>ADMIN</span>}
                    </span>
                    <span className={styles.timestamp}>{formatTime(item.msg.createdAt)}</span>
                  </div>
                  <p className={styles.messageText}>{item.msg.text}</p>
                </div>
              </article>
            );
          })
        )}
      </div>

      {rejection && (
        <div className={styles.rejectionCard} role="alert">
          <div className={styles.rejectionHeader}>
            <strong className={styles.rejectionTitle}>
              Blocked · {rejection.category.replaceAll("_", " ")}
            </strong>
            <span className={styles.sourcePill}>{formatSourceLabel(rejection.source)}</span>
          </div>
          <p className={styles.rejectionReason}>{rejection.reason}</p>
          {rejection.strikeCount !== undefined && (
            <p className={styles.strikeNote}>
              Strike {rejection.strikeCount}/5 — repeated abuse may suspend your account.{" "}
              <button
                type="button"
                className={styles.rulesLink}
                onClick={() => setShowRules(true)}
              >
                Community Rules
              </button>
            </p>
          )}
          {rejection.strikeCount === undefined && (
            <p className={styles.strikeNote}>
              <button
                type="button"
                className={styles.rulesLink}
                onClick={() => setShowRules(true)}
              >
                Community Rules
              </button>
            </p>
          )}
        </div>
      )}

      {sendError && !blockedReason && (
        <p className={styles.sendError} role="alert">
          {retryAfter > 0 ? `Rate limit reached. Retry in ${retryAfter}s.` : sendError}
        </p>
      )}

      {blockedReason ? (
        <div className={styles.blockedCard} role="alert">
          {blockedReason}
        </div>
      ) : !token ? (
        <div className={styles.signInBar}>
          <span className={styles.signInCopy}>Sign in to join the live match chat.</span>
          <Link href="/login" className={styles.signInBtn}>
            Sign In
          </Link>
        </div>
      ) : (
        <form className={styles.composerForm} onSubmit={(e) => void handleSubmit(e)}>
          <div className={styles.composerRow}>
            <input
              type="text"
              className={styles.input}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (rejection) setRejection(null);
                if (sendError && retryAfter === 0) setSendError(null);
              }}
              maxLength={MAX_TEXT_LENGTH}
              placeholder={
                previewMode
                  ? "Live chat will enable once moderation backend deploys…"
                  : "Share your reaction…"
              }
              aria-label="Fan chat message"
              disabled={submitting || previewMode}
            />
            <button
              type="submit"
              className={styles.sendBtn}
              disabled={submitting || previewMode || !text.trim() || retryAfter > 0}
            >
              {retryAfter > 0 ? `${retryAfter}s` : submitting ? "…" : "Send"}
            </button>
          </div>
          <div className={styles.composerMeta}>
            <span className={styles.composerMetaLeft}>
              <span>AI-moderated · keep banter fun</span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                className={styles.rulesLink}
                onClick={() => setShowRules(true)}
              >
                Community Rules
              </button>
            </span>
            <span className={charCountClass}>
              {text.length}/{MAX_TEXT_LENGTH}
            </span>
          </div>
        </form>
      )}

      {showRules && (
        <div
          className={styles.rulesOverlay}
          role="dialog"
          aria-modal="true"
          aria-labelledby="fan-chat-rules-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowRules(false);
          }}
        >
          <div className={styles.rulesModal}>
            <div className={styles.rulesModalHeader}>
              <h3 id="fan-chat-rules-title" className={styles.rulesModalTitle}>
                Community Rules
              </h3>
              <button
                type="button"
                className={styles.rulesCloseBtn}
                onClick={() => setShowRules(false)}
                aria-label="Close community rules"
              >
                Close
              </button>
            </div>
            <ul className={styles.rulesList}>
              <li>
                <strong>Keep banter respectful:</strong> No hate speech, harassment, threats, or
                explicit abuse.
              </li>
              <li>
                <strong>No spam or flooding:</strong> Avoid repeated messages, excessive repeated
                characters, or emoji floods.
              </li>
              <li>
                <strong>Rate limit:</strong> Up to <strong>5 messages per 10 seconds</strong> per
                user.
              </li>
              <li>
                <strong>3-stage moderation:</strong> Messages are checked by deterministic rules and
                AI moderation before posting.
              </li>
              <li>
                <strong>Strike system:</strong> Blocked messages across Fan Chat and Ask AI count
                toward your strikes. Accounts exceeding <strong>5 strikes</strong> are flagged for
                moderator review and may be suspended.
              </li>
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
