"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./ModerationAdminCard.module.css";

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
  const [endpointUnavailable, setEndpointUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);
  const [userEvents, setUserEvents] = useState<ModerationEventRow[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);

  const [confirmBlockId, setConfirmBlockId] = useState<string | null>(null);
  const [blockReason, setBlockReason] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const offendersReqGenRef = useRef(0);
  const logsReqGenRef = useRef(0);

  const loadOffenders = useCallback(async () => {
    const reqGen = ++offendersReqGenRef.current;
    setError(null);
    setEndpointUnavailable(false);
    try {
      const res = await fetch("/api/admin/moderation/offenders?minStrikes=1", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (reqGen !== offendersReqGenRef.current) return;
      if (res.status === 404 || res.status === 501) {
        setEndpointUnavailable(true);
        setOffenders([]);
        return;
      }
      if (!res.ok) {
        throw new Error("Could not load moderation queue right now.");
      }
      const data = (await res.json()) as {
        offenders?: OffenderRow[];
        summary?: OffenderSummary;
      };
      if (reqGen !== offendersReqGenRef.current) return;
      setOffenders(data.offenders ?? []);
      if (data.summary) setSummary(data.summary);
    } catch (err) {
      if (reqGen !== offendersReqGenRef.current) return;
      setError(err instanceof Error ? err.message : "Could not load moderation queue.");
    } finally {
      if (reqGen === offendersReqGenRef.current) {
        setLoading(false);
      }
    }
  }, [token]);

  useEffect(() => {
    void loadOffenders();
  }, [loadOffenders]);

  const toggleLogs = async (userId: string) => {
    if (expandedUserId === userId) {
      logsReqGenRef.current += 1;
      setExpandedUserId(null);
      setLoadingEvents(false);
      return;
    }
    const reqGen = ++logsReqGenRef.current;
    setExpandedUserId(userId);
    setLoadingEvents(true);
    setUserEvents([]);
    try {
      const res = await fetch(
        `/api/admin/moderation/events?userId=${encodeURIComponent(userId)}&limit=20`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (reqGen !== logsReqGenRef.current) return;
      if (res.status === 404 || res.status === 501) {
        setNotice("Moderation event logs endpoint is not deployed on this environment yet.");
        return;
      }
      if (!res.ok) throw new Error("Failed to load logs");
      const data = (await res.json()) as { events?: ModerationEventRow[] };
      if (reqGen !== logsReqGenRef.current) return;
      setUserEvents(data.events ?? []);
    } catch {
      if (reqGen !== logsReqGenRef.current) return;
      setNotice("Could not load user moderation logs.");
    } finally {
      if (reqGen === logsReqGenRef.current) {
        setLoadingEvents(false);
      }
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
      if (res.status === 404 || res.status === 501) {
        setNotice("Moderation block action will activate once the moderation backend is deployed.");
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setNotice(
          res.status >= 500
            ? "Could not block account right now. Please retry."
            : body.error || "Failed to block account.",
        );
        return;
      }
      setConfirmBlockId(null);
      setBlockReason("");
      setNotice("Account blocked immediately.");
      await loadOffenders();
    } catch {
      setNotice("Network error while blocking account. Refreshing queue to verify status.");
      await loadOffenders();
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
      if (res.status === 404 || res.status === 501) {
        setNotice("Moderation unblock action will activate once the moderation backend is deployed.");
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setNotice(
          res.status >= 500
            ? "Could not unblock account right now. Please retry."
            : body.error || "Failed to unblock account.",
        );
        return;
      }
      setNotice("Account unblocked.");
      await loadOffenders();
    } catch {
      setNotice("Network error while unblocking account. Refreshing queue to verify status.");
      await loadOffenders();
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
      if (res.status === 404 || res.status === 501) {
        setNotice("Account deletion endpoint will activate once the moderation backend is deployed.");
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setNotice(
          res.status >= 500
            ? "Could not delete fan account right now. Please retry."
            : body.error || "Failed to delete fan account.",
        );
        return;
      }
      setConfirmDeleteId(null);
      if (expandedUserId === userId) setExpandedUserId(null);
      setNotice("Fan account deleted and existing tokens revoked.");
      await loadOffenders();
    } catch {
      setNotice("Network error while deleting fan account. Refreshing queue to verify status.");
      await loadOffenders();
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
    <section className={styles.card} aria-label="Abuse and Moderation Queue">
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <div className={styles.titleRow}>
            <h2 className={styles.title}>Abuse &amp; Moderation</h2>
            <span className={styles.badgeNeutral}>
              {endpointUnavailable ? "Preview" : "Live Queue"}
            </span>
          </div>
          <p className={styles.subtitle}>
            Review flagged accounts across Fan Chat and Ask AI, inspect strike logs, and enforce suspensions.
          </p>
        </div>
        <button
          type="button"
          className={styles.refreshBtn}
          disabled={loading}
          onClick={() => void loadOffenders()}
        >
          Refresh
        </button>
      </div>

      <div className={styles.kpiGrid}>
        <div
          className={`${styles.kpiTile} ${
            summary.overThreshold > 0 ? styles.kpiTileAlert : ""
          }`}
        >
          <span className={styles.kpiLabel}>Flagged &gt;5</span>
          <span
            className={`${styles.kpiValue} ${
              summary.overThreshold > 0 ? styles.kpiValueAlert : ""
            }`}
          >
            {summary.overThreshold}
          </span>
        </div>
        <div className={styles.kpiTile}>
          <span className={styles.kpiLabel}>Blocked</span>
          <span className={styles.kpiValue}>{summary.blockedCount}</span>
        </div>
        <div className={styles.kpiTile}>
          <span className={styles.kpiLabel}>Total Events</span>
          <span className={styles.kpiValue}>{summary.totalEvents}</span>
        </div>
      </div>

      <div className={styles.filterBar} role="tablist" aria-label="Moderation queue filters">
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
            role="tab"
            aria-selected={filter === id}
            className={`${styles.filterBtn} ${
              filter === id ? styles.filterBtnActive : ""
            }`}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {notice && (
        <div role="status" className={styles.noticeBanner}>
          {notice}
        </div>
      )}

      {endpointUnavailable ? (
        <div role="status" className={styles.infoBanner}>
          <div>
            <span className={styles.infoBannerTitle}>
              Moderation backend not connected on this branch
            </span>
            The offender queue, event logs, and block/unblock actions will activate automatically once the moderation API endpoints are merged and deployed.
          </div>
        </div>
      ) : error ? (
        <div role="alert" className={styles.errorBanner}>
          {error}
        </div>
      ) : loading ? (
        <div className={styles.emptyState}>Loading moderation events…</div>
      ) : filtered.length === 0 ? (
        <div className={styles.emptyState}>No accounts match this filter.</div>
      ) : (
        <div className={styles.offenderList}>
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
                className={`${styles.offenderCard} ${
                  off.flaggedForAction ? styles.offenderCardFlagged : ""
                }`}
              >
                <div className={styles.offenderTop}>
                  <div className={styles.identity}>
                    <div className={styles.nameRow}>
                      <span className={styles.userName}>
                        {off.userName || "Unknown user"}
                      </span>
                      {off.role && (
                        <span className={styles.roleBadge}>
                          {off.isRootAdmin ? "Root" : off.role}
                        </span>
                      )}
                      {off.isBlocked && (
                        <span className={styles.statusBlocked}>Blocked</span>
                      )}
                    </div>
                    <div className={styles.userEmail}>
                      {off.email || off.userId}
                    </div>
                  </div>
                  <div className={styles.strikeGroup}>
                    <span className={styles.strikePill}>
                      Chat: {off.fanChatStrikes}
                    </span>
                    <span className={styles.strikePill}>
                      Ask AI: {off.askAiStrikes}
                    </span>
                    <span
                      className={`${styles.strikePill} ${
                        off.flaggedForAction ? styles.strikePillAlert : ""
                      }`}
                    >
                      Total: {off.totalStrikes}
                    </span>
                  </div>
                </div>

                <div className={styles.lastOffense}>
                  <span className={styles.lastSurfaceTag}>
                    Last ({off.lastSurface === "ask_ai" ? "Ask AI" : "Fan Chat"}):
                  </span>{" "}
                  {off.lastReason}
                </div>

                <div className={styles.actionRow}>
                  <button
                    type="button"
                    className={styles.actionBtn}
                    onClick={() => void toggleLogs(off.userId)}
                  >
                    {expandedUserId === off.userId ? "Hide Logs" : "View Logs"}
                  </button>

                  {canModerate && !off.isBlocked && (
                    <button
                      type="button"
                      className={styles.actionBtn}
                      disabled={busy}
                      onClick={() => {
                        setConfirmBlockId(
                          confirmBlockId === off.userId ? null : off.userId,
                        );
                        setConfirmDeleteId(null);
                      }}
                    >
                      Block Account
                    </button>
                  )}

                  {canModerate && off.isBlocked && (
                    <button
                      type="button"
                      className={`${styles.actionBtn} ${styles.actionBtnAccent}`}
                      disabled={busy}
                      onClick={() => void handleUnblock(off.userId)}
                    >
                      Unblock
                    </button>
                  )}

                  {canDelete && (
                    <button
                      type="button"
                      className={`${styles.actionBtn} ${styles.actionBtnDanger}`}
                      disabled={busy}
                      onClick={() => {
                        setConfirmDeleteId(
                          confirmDeleteId === off.userId ? null : off.userId,
                        );
                        setConfirmBlockId(null);
                      }}
                    >
                      Delete Account
                    </button>
                  )}
                </div>

                {confirmBlockId === off.userId && (
                  <div className={styles.confirmRow}>
                    <input
                      type="text"
                      className={styles.reasonInput}
                      value={blockReason}
                      onChange={(e) => setBlockReason(e.target.value)}
                      placeholder="Optional suspension reason"
                      maxLength={200}
                    />
                    <button
                      type="button"
                      className={`${styles.actionBtn} ${styles.actionBtnDanger}`}
                      disabled={busy}
                      onClick={() => void handleBlock(off.userId)}
                    >
                      Confirm Block
                    </button>
                  </div>
                )}

                {confirmDeleteId === off.userId && (
                  <div className={styles.confirmRow}>
                    <span className={styles.confirmText}>
                      Permanently delete this fan account?
                    </span>
                    <button
                      type="button"
                      className={`${styles.actionBtn} ${styles.actionBtnDanger}`}
                      disabled={busy}
                      onClick={() => void handleDelete(off.userId)}
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                )}

                {expandedUserId === off.userId && (
                  <div className={styles.eventsPanel}>
                    {loadingEvents ? (
                      <span className={styles.subtitle}>Loading logs…</span>
                    ) : userEvents.length === 0 ? (
                      <span className={styles.subtitle}>No recent events.</span>
                    ) : (
                      userEvents.map((evt) => (
                        <div key={evt.id} className={styles.eventItem}>
                          <div className={styles.eventMeta}>
                            <span className={styles.eventTag}>
                              [{evt.surface === "ask_ai" ? "Ask AI" : "Chat"}]{" "}
                              {evt.category}
                            </span>
                            <span className={styles.eventSource}>{evt.source}</span>
                          </div>
                          <div className={styles.eventBody}>{evt.messageText}</div>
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
