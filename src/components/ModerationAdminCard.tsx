"use client";

import { useCallback, useEffect, useState } from "react";

interface OffenderRow {
  userId: string;
  userName: string | null;
  email: string | null;
  role: "fan" | "admin" | null;
  isRootAdmin: boolean;
  isBlocked: boolean;
  blockedReason: string | null;
  fanChatStrikes: number;
  askAiStrikes: number;
  totalStrikes: number;
  flaggedForAction: boolean;
  lastOffenseAt: string;
  lastCategory: string;
  lastReason: string;
  lastSurface: "fan_chat" | "ask_ai";
}

interface ModerationEventRow {
  id: string;
  surface: "fan_chat" | "ask_ai";
  messageText: string;
  category: string;
  reason: string;
  source: string;
  model: string | null;
  createdAt: string;
}

interface OffenderSummary {
  totalFlagged: number;
  overThreshold: number;
  blockedCount: number;
  totalEvents: number;
}

type FilterMode = "repeat" | "all" | "blocked";

export function ModerationAdminCard({
  token,
  currentUserId,
  isRootAdmin,
}: {
  token: string;
  currentUserId: string;
  isRootAdmin: boolean;
}) {
  const [filter, setFilter] = useState<FilterMode>("repeat");
  const [offenders, setOffenders] = useState<OffenderRow[]>([]);
  const [summary, setSummary] = useState<OffenderSummary>({
    totalFlagged: 0,
    overThreshold: 0,
    blockedCount: 0,
    totalEvents: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);
  const [userEvents, setUserEvents] = useState<ModerationEventRow[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);

  const [confirmBlockId, setConfirmBlockId] = useState<string | null>(null);
  const [blockReason, setBlockReason] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadOffenders = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch("/api/admin/moderation/offenders?minStrikes=1", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        throw new Error(`Could not load moderation queue (${res.status})`);
      }
      const data = (await res.json()) as {
        offenders?: OffenderRow[];
        summary?: OffenderSummary;
      };
      setOffenders(data.offenders ?? []);
      if (data.summary) setSummary(data.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load moderation queue.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadOffenders();
  }, [loadOffenders]);

  const toggleLogs = async (userId: string) => {
    if (expandedUserId === userId) {
      setExpandedUserId(null);
      return;
    }
    setExpandedUserId(userId);
    setLoadingEvents(true);
    setUserEvents([]);
    try {
      const res = await fetch(
        `/api/admin/moderation/events?userId=${encodeURIComponent(userId)}&limit=20`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!res.ok) throw new Error("Failed to load logs");
      const data = (await res.json()) as { events?: ModerationEventRow[] };
      setUserEvents(data.events ?? []);
    } catch {
      setNotice("Could not load user moderation logs.");
    } finally {
      setLoadingEvents(false);
    }
  };

  const handleBlock = async (userId: string) => {
    setBusyId(userId);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/admin/moderation/users/${encodeURIComponent(userId)}/block`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            reason: blockReason.trim() || "Repeated abuse violations (>5 strikes)",
          }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setNotice(body.error || "Failed to block account.");
        return;
      }
      setConfirmBlockId(null);
      setBlockReason("");
      setNotice("Account blocked immediately.");
      await loadOffenders();
    } catch {
      setNotice("Network error while blocking account.");
    } finally {
      setBusyId(null);
    }
  };

  const handleUnblock = async (userId: string) => {
    setBusyId(userId);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/admin/moderation/users/${encodeURIComponent(userId)}/unblock`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setNotice(body.error || "Failed to unblock account.");
        return;
      }
      setNotice("Account unblocked.");
      await loadOffenders();
    } catch {
      setNotice("Network error while unblocking account.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (userId: string) => {
    setBusyId(userId);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/admin/moderation/users/${encodeURIComponent(userId)}`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ confirm: true }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setNotice(body.error || "Failed to delete fan account.");
        return;
      }
      setConfirmDeleteId(null);
      if (expandedUserId === userId) setExpandedUserId(null);
      setNotice("Fan account deleted and existing tokens revoked.");
      await loadOffenders();
    } catch {
      setNotice("Network error while deleting fan account.");
    } finally {
      setBusyId(null);
    }
  };

  const filtered = offenders.filter((row) => {
    if (filter === "repeat") return row.flaggedForAction;
    if (filter === "blocked") return row.isBlocked;
    return true;
  });

  return (
    <section className="card" aria-label="Abuse and Moderation Queue">
      <div className="feed-header" style={{ flexWrap: "wrap", gap: "0.4rem" }}>
        <h2 style={{ fontSize: "1.05rem" }}>Abuse &amp; Moderation</h2>
        <button type="button" className="mini-btn" onClick={() => void loadOffenders()}>
          Refresh
        </button>
      </div>

      <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
        <span className="status-pill">Flagged &gt;5: {summary.overThreshold}</span>
        <span className="status-pill">Blocked: {summary.blockedCount}</span>
        <span className="status-pill">Total Events: {summary.totalEvents}</span>
      </div>

      <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.85rem" }}>
        {(
          [
            ["repeat", "Repeat Offenders (>5)"],
            ["all", "All Flagged"],
            ["blocked", "Blocked Accounts"],
          ] as Array<[FilterMode, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={filter === id ? "pill-btn pill-btn-active" : "pill-btn"}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {notice && (
        <p role="status" className="muted" style={{ marginBottom: "0.65rem", fontSize: "0.84rem" }}>
          {notice}
        </p>
      )}

      {error ? (
        <div role="alert" style={{ color: "#fca5a5", fontSize: "0.85rem" }}>
          {error}
        </div>
      ) : loading ? (
        <p className="muted" style={{ fontSize: "0.85rem" }}>
          Loading moderation events…
        </p>
      ) : filtered.length === 0 ? (
        <p className="muted" style={{ fontSize: "0.85rem" }}>
          No accounts match this filter.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
          {filtered.map((off) => {
            const canModerate =
              off.userId !== currentUserId &&
              !off.isRootAdmin &&
              (off.role !== "admin" || isRootAdmin);
            const canDelete = canModerate && off.role === "fan";
            const busy = busyId === off.userId;

            return (
              <div
                key={off.userId}
                style={{
                  padding: "0.7rem",
                  borderRadius: "0.6rem",
                  background: "var(--surface-elevated)",
                  border: off.flaggedForAction
                    ? "1px solid rgba(248, 113, 113, 0.5)"
                    : "1px solid var(--border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.5rem",
                }}
              >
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
                    <div style={{ fontWeight: 600, fontSize: "0.92rem" }}>
                      {off.userName || "Unknown user"}{" "}
                      {off.isBlocked && (
                        <span style={{ color: "#fca5a5", fontSize: "0.75rem" }}>· Blocked</span>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: "0.78rem" }}>
                      {off.email || off.userId}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
                    <span className="status-pill" style={{ fontSize: "0.72rem" }}>
                      Chat: {off.fanChatStrikes}
                    </span>
                    <span className="status-pill" style={{ fontSize: "0.72rem" }}>
                      Ask AI: {off.askAiStrikes}
                    </span>
                    <span
                      className="status-pill"
                      style={{
                        fontSize: "0.72rem",
                        color: off.flaggedForAction ? "#fca5a5" : undefined,
                        borderColor: off.flaggedForAction
                          ? "rgba(248, 113, 113, 0.6)"
                          : undefined,
                      }}
                    >
                      Total: {off.totalStrikes}
                    </span>
                  </div>
                </div>

                <div className="muted" style={{ fontSize: "0.78rem" }}>
                  Last ({off.lastSurface === "ask_ai" ? "Ask AI" : "Fan Chat"}): {off.lastReason}
                </div>

                <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => void toggleLogs(off.userId)}
                  >
                    {expandedUserId === off.userId ? "Hide Logs" : "View Logs"}
                  </button>

                  {canModerate && !off.isBlocked && (
                    <button
                      type="button"
                      className="mini-btn"
                      disabled={busy}
                      onClick={() => {
                        setConfirmBlockId(confirmBlockId === off.userId ? null : off.userId);
                        setConfirmDeleteId(null);
                      }}
                    >
                      Block Account
                    </button>
                  )}

                  {canModerate && off.isBlocked && (
                    <button
                      type="button"
                      className="mini-btn mini-btn-accent"
                      disabled={busy}
                      onClick={() => void handleUnblock(off.userId)}
                    >
                      Unblock
                    </button>
                  )}

                  {canDelete && (
                    <button
                      type="button"
                      className="mini-btn"
                      disabled={busy}
                      style={{ color: "#fca5a5" }}
                      onClick={() => {
                        setConfirmDeleteId(confirmDeleteId === off.userId ? null : off.userId);
                        setConfirmBlockId(null);
                      }}
                    >
                      Delete Account
                    </button>
                  )}
                </div>

                {confirmBlockId === off.userId && (
                  <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", alignItems: "center" }}>
                    <input
                      type="text"
                      value={blockReason}
                      onChange={(e) => setBlockReason(e.target.value)}
                      placeholder="Optional suspension reason"
                      maxLength={200}
                      style={{
                        flex: 1,
                        minWidth: "160px",
                        padding: "0.4rem 0.6rem",
                        borderRadius: "0.4rem",
                        border: "1px solid var(--border)",
                        background: "var(--surface)",
                        color: "var(--text)",
                        fontSize: "0.82rem",
                      }}
                    />
                    <button
                      type="button"
                      className="mini-btn"
                      disabled={busy}
                      style={{ color: "#fca5a5" }}
                      onClick={() => void handleBlock(off.userId)}
                    >
                      Confirm Block
                    </button>
                  </div>
                )}

                {confirmDeleteId === off.userId && (
                  <div style={{ display: "flex", gap: "0.4rem", alignItems: "center", flexWrap: "wrap" }}>
                    <span style={{ fontSize: "0.78rem", color: "#fca5a5" }}>
                      Permanently delete this fan account?
                    </span>
                    <button
                      type="button"
                      className="mini-btn"
                      disabled={busy}
                      style={{ color: "#fca5a5" }}
                      onClick={() => void handleDelete(off.userId)}
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                )}

                {expandedUserId === off.userId && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "0.35rem",
                      padding: "0.5rem",
                      borderRadius: "0.45rem",
                      background: "var(--surface)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    {loadingEvents ? (
                      <span className="muted" style={{ fontSize: "0.78rem" }}>
                        Loading logs…
                      </span>
                    ) : userEvents.length === 0 ? (
                      <span className="muted" style={{ fontSize: "0.78rem" }}>
                        No recent events.
                      </span>
                    ) : (
                      userEvents.map((evt) => (
                        <div
                          key={evt.id}
                          style={{
                            fontSize: "0.78rem",
                            paddingBottom: "0.3rem",
                            borderBottom: "1px solid var(--border)",
                            overflowWrap: "anywhere",
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", gap: "0.4rem" }}>
                            <strong>
                              [{evt.surface === "ask_ai" ? "Ask AI" : "Chat"}] {evt.category}
                            </strong>
                            <span className="muted">{evt.source}</span>
                          </div>
                          <div>{evt.messageText}</div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
