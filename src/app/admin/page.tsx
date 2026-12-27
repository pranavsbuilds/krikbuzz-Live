"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { TOKEN_STORAGE_KEY } from "@/components/AuthBar";
import { ModerationAdminCard } from "@/components/ModerationAdminCard";

interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: "fan" | "admin";
  isRootAdmin: boolean;
}

interface PublicAdmin {
  id: string;
  email: string;
  name: string;
  role: "fan" | "admin";
  isRootAdmin: boolean;
  createdAt: string;
}

interface PendingInvite {
  id: string;
  email: string | null;
  expiresAt: string;
  createdAt: string;
}

interface MatchSummary {
  id: string;
  title: string;
  status: string;
  cycle: number;
  currentInnings: number;
  scorecard: {
    runs: number;
    wickets: number;
    overs: string;
    runRate: number;
    target: number | null;
  };
}

const SIMULATE_SCENARIOS = [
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

const INPUT_STYLE: React.CSSProperties = {
  width: "100%",
  padding: "0.55rem 0.7rem",
  borderRadius: "0.5rem",
  border: "1px solid var(--border)",
  background: "var(--surface-elevated)",
  color: "var(--text)",
  fontSize: "0.9rem",
};

export default function AdminPage() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [simNotice, setSimNotice] = useState<string | null>(null);
  const [stepping, setStepping] = useState(false);

  const [admins, setAdmins] = useState<PublicAdmin[]>([]);
  const [pendingInvites, setPendingInvites] = useState<PendingInvite[]>([]);
  const [maxAdmins, setMaxAdmins] = useState(4);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyAdminAction, setBusyAdminAction] = useState(false);

  const clearAuth = useCallback(() => {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
    setToken(null);
    setUser(null);
  }, []);

  const loadMatch = useCallback(async () => {
    setMatchError(null);
    const res = await fetch("/api/matches");
    if (!res.ok) {
      throw new Error("Could not load match status.");
    }
    const data = (await res.json()) as { matches?: MatchSummary[] };
    const demo = (data.matches ?? []).find((m) => m.id === "demo") ?? data.matches?.[0] ?? null;
    setMatch(demo);
  }, []);

  const loadAdminDirectory = useCallback(
    async (authToken: string) => {
      setDirectoryError(null);
      const res = await fetch("/api/admin/admins", {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        clearAuth();
        return;
      }
      if (!res.ok) {
        throw new Error("Could not load admin directory.");
      }
      const data = (await res.json()) as {
        admins?: PublicAdmin[];
        pendingInvites?: PendingInvite[];
        maxAdmins?: number;
      };
      setAdmins(data.admins ?? []);
      setPendingInvites(data.pendingInvites ?? []);
      setMaxAdmins(data.maxAdmins ?? 4);
    },
    [clearAuth],
  );

  const verifySession = useCallback(async () => {
    setLoading(true);
    setSessionError(null);
    const stored =
      typeof window !== "undefined"
        ? window.localStorage.getItem(TOKEN_STORAGE_KEY)
        : null;

    if (!stored) {
      setToken(null);
      setUser(null);
      setLoading(false);
      return;
    }

    setToken(stored);
    try {
      const res = await fetch("/api/auth/me", {
        headers: { Authorization: `Bearer ${stored}` },
      });
      if (res.status === 401) {
        clearAuth();
        return;
      }
      if (!res.ok) {
        setSessionError("Could not verify admin session due to a server error.");
        return;
      }
      const data = (await res.json()) as { user?: AuthUser };
      const loadedUser = data.user ?? null;
      setUser(loadedUser);
      if (loadedUser?.role === "admin") {
        const tasks: Array<Promise<void>> = [
          loadMatch().catch((err) => {
            setMatchError(
              err instanceof Error ? err.message : "Could not load match status.",
            );
          }),
        ];
        if (loadedUser.isRootAdmin) {
          tasks.push(
            loadAdminDirectory(stored).catch((err) => {
              setDirectoryError(
                err instanceof Error
                  ? err.message
                  : "Could not load admin directory.",
              );
            }),
          );
        }
        await Promise.allSettled(tasks);
      }
    } catch {
      setSessionError("Network error while verifying admin session.");
    } finally {
      setLoading(false);
    }
  }, [clearAuth, loadAdminDirectory, loadMatch]);

  useEffect(() => {
    void verifySession();
  }, [verifySession]);

  const handleSimulate = async (scenario: string) => {
    if (!token) return;
    setStepping(true);
    setSimNotice(null);
    try {
      const targetId = match?.id ?? "demo";
      const res = await fetch(`/api/matches/${targetId}/simulate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ scenario }),
      });
      if (res.status === 401) {
        clearAuth();
        setSimNotice("Session expired or revoked. Please sign in again.");
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        balls?: Array<{ commentary?: string | null; totalRuns?: number; isWicket?: boolean }>;
      };
      if (!res.ok) {
        setSimNotice(data.error ?? "Simulation step failed");
        return;
      }
      const lastBall = data.balls?.[data.balls.length - 1];
      setSimNotice(
        lastBall?.commentary
          ? `Simulated (${scenario}): ${lastBall.commentary}`
          : `Simulated scenario "${scenario}"`,
      );
      await loadMatch();
    } catch {
      setSimNotice("Network error while simulating delivery");
    } finally {
      setStepping(false);
    }
  };

  const handleCreateInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setBusyAdminAction(true);
    setAdminNotice(null);
    setCopied(false);
    try {
      const res = await fetch("/api/admin/invites", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          email: inviteEmail.trim() ? inviteEmail.trim() : undefined,
        }),
      });
      if (res.status === 401) {
        clearAuth();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        inviteUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.inviteUrl) {
        setAdminNotice(data.error ?? "Could not create invite");
        return;
      }
      setCreatedInviteUrl(data.inviteUrl);
      setInviteEmail("");
      await loadAdminDirectory(token);
    } catch {
      setAdminNotice("Network error creating invite");
    } finally {
      setBusyAdminAction(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!createdInviteUrl || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(createdInviteUrl);
      setCopied(true);
    } catch {
      setAdminNotice("Could not copy automatically — copy the URL manually.");
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    if (!token) return;
    setBusyAdminAction(true);
    setAdminNotice(null);
    try {
      const res = await fetch(`/api/admin/invites/${inviteId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        clearAuth();
        return;
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setAdminNotice(data.error ?? "Could not revoke invite");
        return;
      }
      await loadAdminDirectory(token);
    } catch {
      setAdminNotice(
        "Network error while revoking invite — result is uncertain. Please refresh to verify.",
      );
    } finally {
      setBusyAdminAction(false);
    }
  };

  const handleDeleteAdmin = async (adminId: string) => {
    if (!token) return;
    setBusyAdminAction(true);
    setAdminNotice(null);
    try {
      const res = await fetch(`/api/admin/admins/${adminId}`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ confirm: true }),
      });
      if (res.status === 401) {
        clearAuth();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setAdminNotice(data.error ?? "Could not delete admin");
        return;
      }
      setConfirmDeleteId(null);
      await loadAdminDirectory(token);
    } catch {
      setAdminNotice(
        "Network error while deleting admin — result is uncertain. Please refresh to verify.",
      );
    } finally {
      setBusyAdminAction(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="top-bar">
        <Link
          href="/"
          className="brand"
          style={{ textDecoration: "none", color: "var(--text)" }}
        >
          Krikbuzz Admin
        </Link>
        <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
          <Link
            href="/"
            className="mini-btn"
            style={{ textDecoration: "none", color: "var(--text)" }}
          >
            Live Match
          </Link>
          {user && (
            <button type="button" className="mini-btn" onClick={clearAuth}>
              Sign Out
            </button>
          )}
        </div>
      </header>

      <main className="main-content">
        {loading && (
          <section className="card">
            <p className="muted">Verifying admin session...</p>
          </section>
        )}

        {!loading && sessionError && (
          <section className="card">
            <h1 style={{ fontSize: "1.1rem", marginBottom: "0.35rem" }}>
              Session Verification Failed
            </h1>
            <p role="alert" className="muted" style={{ color: "#fca5a5", marginBottom: "0.85rem" }}>
              {sessionError}
            </p>
            <div className="state-actions">
              <button
                type="button"
                className="pill-btn pill-btn-active"
                onClick={() => void verifySession()}
              >
                Retry Verification
              </button>
              <Link
                href="/"
                className="pill-btn"
                style={{ textDecoration: "none" }}
              >
                Back to Match
              </Link>
            </div>
          </section>
        )}

        {!loading && !sessionError && (!user || user.role !== "admin") && (
          <section className="card">
            <h1 style={{ fontSize: "1.1rem", marginBottom: "0.35rem" }}>
              Admin Access Required
            </h1>
            <p className="muted" style={{ marginBottom: "0.85rem" }}>
              {user
                ? `Signed in as ${user.name} (${user.role}). Only admins can access this page.`
                : "Sign in with an admin account to control the match simulator."}
            </p>
            <div className="state-actions">
              <Link
                href="/login"
                className="pill-btn pill-btn-active"
                style={{ textDecoration: "none" }}
              >
                Sign In
              </Link>
              <Link
                href="/"
                className="pill-btn"
                style={{ textDecoration: "none" }}
              >
                Back to Match
              </Link>
            </div>
          </section>
        )}

        {!loading && user && user.role === "admin" && (
          <>
            <section className="card">
              <div className="feed-header">
                <h1 style={{ fontSize: "1.05rem" }}>Match Simulator Controls</h1>
                <span className="status-pill">
                  {user.isRootAdmin ? "Root Admin" : "Invited Admin"}
                </span>
              </div>

              {matchError ? (
                <div style={{ marginBottom: "0.75rem" }}>
                  <p role="alert" className="muted" style={{ color: "#fca5a5" }}>
                    {matchError}
                  </p>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ marginTop: "0.35rem" }}
                    onClick={() =>
                      void loadMatch().catch((err) =>
                        setMatchError(
                          err instanceof Error
                            ? err.message
                            : "Could not load match status.",
                        ),
                      )
                    }
                  >
                    Retry Match Load
                  </button>
                </div>
              ) : match ? (
                <div style={{ marginBottom: "0.75rem" }}>
                  <p style={{ fontWeight: 700, fontSize: "0.95rem" }}>{match.title}</p>
                  <p className="muted">
                    Status: {match.status} · Cycle {match.cycle} · Innings{" "}
                    {match.currentInnings} · {match.scorecard.runs}/
                    {match.scorecard.wickets} ({match.scorecard.overs} ov)
                  </p>
                </div>
              ) : (
                <p className="muted" style={{ marginBottom: "0.75rem" }}>
                  Loading match status...
                </p>
              )}

              <div className="state-actions">
                {SIMULATE_SCENARIOS.map((scenario) => (
                  <button
                    key={scenario}
                    type="button"
                    disabled={stepping}
                    className="pill-btn"
                    onClick={() => void handleSimulate(scenario)}
                  >
                    {scenario}
                  </button>
                ))}
              </div>

              {simNotice && (
                <p className="muted" style={{ marginTop: "0.75rem" }}>
                  {simNotice}
                </p>
              )}
            </section>

            {token && (
              <ModerationAdminCard
                token={token}
                currentUserId={user.id}
                isRootAdmin={user.isRootAdmin}
              />
            )}

            {user.isRootAdmin && (
              <section className="card">
                <div className="feed-header">
                  <h2 style={{ fontSize: "1.05rem" }}>
                    Admins ({admins.length} / {maxAdmins})
                  </h2>
                  <span className="status-pill">Root Only</span>
                </div>

                <form
                  onSubmit={handleCreateInvite}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.6rem",
                    marginBottom: "1rem",
                  }}
                >
                  <label style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                    <span className="muted">
                      Optional Invitee Email (leave blank for open one-time link)
                    </span>
                    <input
                      type="email"
                      maxLength={254}
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="co-admin@example.com"
                      style={INPUT_STYLE}
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={busyAdminAction}
                    className="pill-btn pill-btn-active"
                    style={{ alignSelf: "flex-start" }}
                  >
                    Create Invite Link
                  </button>
                </form>

                {createdInviteUrl && (
                  <div
                    className="state-card"
                    style={{ borderRadius: "0.6rem", marginBottom: "1rem" }}
                  >
                    <p className="accent-text" style={{ marginBottom: "0.35rem" }}>
                      One-time invite link (shown once):
                    </p>
                    <input
                      type="text"
                      readOnly
                      value={createdInviteUrl}
                      aria-label="One-time invite URL"
                      style={{ ...INPUT_STYLE, marginBottom: "0.5rem" }}
                    />
                    <button
                      type="button"
                      className="mini-btn mini-btn-accent"
                      onClick={() => void handleCopyInvite()}
                    >
                      {copied ? "Copied" : "Copy Link"}
                    </button>
                  </div>
                )}

                {directoryError && (
                  <div style={{ marginBottom: "0.75rem" }}>
                    <p role="alert" className="muted" style={{ color: "#fca5a5" }}>
                      {directoryError}
                    </p>
                    <button
                      type="button"
                      className="mini-btn"
                      style={{ marginTop: "0.35rem" }}
                      onClick={() => {
                        if (!token) return;
                        void loadAdminDirectory(token).catch((err) =>
                          setDirectoryError(
                            err instanceof Error
                              ? err.message
                              : "Could not load admin directory.",
                          ),
                        );
                      }}
                    >
                      Retry Directory Load
                    </button>
                  </div>
                )}

                {adminNotice && (
                  <p
                    role="alert"
                    style={{
                      color: "#fca5a5",
                      fontSize: "0.85rem",
                      fontWeight: 600,
                      marginBottom: "0.75rem",
                    }}
                  >
                    {adminNotice}
                  </p>
                )}

                <ul className="ball-list" style={{ marginBottom: "1rem" }}>
                  {admins.map((adm) => (
                    <li
                      key={adm.id}
                      className="ball-item"
                      style={{
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <p style={{ fontWeight: 700, fontSize: "0.88rem" }}>
                          {adm.name}{" "}
                          <span className="status-pill" style={{ marginLeft: "0.3rem" }}>
                            {adm.isRootAdmin ? "Root" : "Invited"}
                          </span>
                        </p>
                        <p className="muted">{adm.email}</p>
                      </div>

                      {!adm.isRootAdmin && (
                        <div style={{ display: "flex", gap: "0.4rem" }}>
                          {confirmDeleteId === adm.id ? (
                            <>
                              <button
                                type="button"
                                disabled={busyAdminAction}
                                className="mini-btn"
                                style={{
                                  background: "rgba(239, 68, 68, 0.25)",
                                  color: "#fca5a5",
                                  borderColor: "rgba(239, 68, 68, 0.55)",
                                }}
                                onClick={() => void handleDeleteAdmin(adm.id)}
                              >
                                Confirm Delete
                              </button>
                              <button
                                type="button"
                                disabled={busyAdminAction}
                                className="mini-btn"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={busyAdminAction}
                              className="mini-btn"
                              onClick={() => setConfirmDeleteId(adm.id)}
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>

                {pendingInvites.length > 0 && (
                  <div className="upcoming-section">
                    <h3 className="upcoming-heading">
                      Pending Invites ({pendingInvites.length})
                    </h3>
                    <ul className="ball-list">
                      {pendingInvites.map((inv) => (
                        <li
                          key={inv.id}
                          className="ball-item"
                          style={{
                            alignItems: "center",
                            justifyContent: "space-between",
                            flexWrap: "wrap",
                          }}
                        >
                          <div>
                            <p style={{ fontSize: "0.85rem", fontWeight: 600 }}>
                              {inv.email ?? "Open one-time invite"}
                            </p>
                            <p className="muted">
                              Expires {new Date(inv.expiresAt).toLocaleString()}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busyAdminAction}
                            className="mini-btn"
                            onClick={() => void handleRevokeInvite(inv.id)}
                          >
                            Revoke
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
