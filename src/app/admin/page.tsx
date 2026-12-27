"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { TOKEN_STORAGE_KEY } from "@/components/AuthBar";
import { ModerationAdminCard } from "@/components/ModerationAdminCard";
import styles from "./admin.module.css";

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

function scenarioClassName(scenario: (typeof SIMULATE_SCENARIOS)[number]): string {
  switch (scenario) {
    case "random":
      return `${styles.simBtn} ${styles.simBtnPrimary}`;
    case "wicket":
      return `${styles.simBtn} ${styles.simBtnWicket}`;
    case "4":
      return `${styles.simBtn} ${styles.simBtnFour}`;
    case "6":
      return `${styles.simBtn} ${styles.simBtnSix}`;
    case "wide":
    case "no_ball":
      return `${styles.simBtn} ${styles.simBtnExtra}`;
    default:
      return styles.simBtn;
  }
}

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
    <div className={styles.shell}>
      <header className={styles.topBar}>
        <div className={styles.topBarInner}>
          <Link href="/" className={styles.brandLink}>
            <img
              src="/logo.svg"
              alt="Krikbuzz Live"
              width={32}
              height={32}
              className={styles.brandLogo}
            />
            <span>
              KRIKBUZZ <span className={styles.brandAccent}>ADMIN</span>
            </span>
          </Link>
          <div className={styles.topBarActions}>
            <Link href="/" className={styles.navBtn}>
              ← Live Match
            </Link>
            {user && (
              <button type="button" className={styles.navBtn} onClick={clearAuth}>
                Sign Out
              </button>
            )}
          </div>
        </div>
      </header>

      <main className={styles.main}>
        {loading && (
          <section className={styles.card}>
            <p className={styles.cardDescription}>Verifying admin session...</p>
          </section>
        )}

        {!loading && sessionError && (
          <section className={styles.card}>
            <div className={styles.cardHeader}>
              <h1 className={styles.cardTitle}>Session Verification Failed</h1>
            </div>
            <p role="alert" className={styles.errorBar}>
              {sessionError}
            </p>
            <div className={styles.stateActions}>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={() => void verifySession()}
              >
                Retry Verification
              </button>
              <Link href="/" className={styles.secondaryBtn}>
                Back to Match
              </Link>
            </div>
          </section>
        )}

        {!loading && !sessionError && (!user || user.role !== "admin") && (
          <section className={styles.card}>
            <div className={styles.cardHeader}>
              <h1 className={styles.cardTitle}>Admin Access Required</h1>
            </div>
            <p className={styles.cardDescription}>
              {user
                ? `Signed in as ${user.name} (${user.role}). Only admins can access this page.`
                : "Sign in with an admin account to control the match simulator."}
            </p>
            <div className={styles.stateActions}>
              <Link href="/login" className={styles.primaryBtn}>
                Sign In
              </Link>
              <Link href="/" className={styles.secondaryBtn}>
                Back to Match
              </Link>
            </div>
          </section>
        )}

        {!loading && user && user.role === "admin" && (
          <>
            <section className={styles.heroHeader} aria-label="Admin console overview">
              <div className={styles.heroTop}>
                <div>
                  <h1 className={styles.heroTitle}>Broadcast Control Console</h1>
                  <p className={styles.heroSubtitle}>
                    Signed in as {user.name} ({user.email})
                  </p>
                </div>
                <span
                  className={`${styles.rolePill} ${
                    user.isRootAdmin ? styles.rolePillRoot : ""
                  }`}
                >
                  {user.isRootAdmin ? "Root Admin" : "Invited Admin"}
                </span>
              </div>

              <div className={styles.kpiStrip}>
                <div className={styles.kpiCard}>
                  <span className={styles.kpiLabel}>Match Status</span>
                  <span className={styles.kpiValue}>
                    {match ? match.status : "—"}
                  </span>
                  <span className={styles.kpiSub}>
                    {match ? `Cycle ${match.cycle} · Inn ${match.currentInnings}` : "Loading"}
                  </span>
                </div>
                <div className={styles.kpiCard}>
                  <span className={styles.kpiLabel}>Live Score</span>
                  <span className={styles.kpiValue}>
                    {match ? `${match.scorecard.runs}/${match.scorecard.wickets}` : "—"}
                  </span>
                  <span className={styles.kpiSub}>
                    {match ? `${match.scorecard.overs} ov · CRR ${match.scorecard.runRate}` : "—"}
                  </span>
                </div>
                <div className={styles.kpiCard}>
                  <span className={styles.kpiLabel}>Admin Roster</span>
                  <span className={styles.kpiValue}>
                    {user.isRootAdmin ? `${admins.length}/${maxAdmins}` : "Active"}
                  </span>
                  <span className={styles.kpiSub}>
                    {user.isRootAdmin ? `${pendingInvites.length} pending` : "Standard access"}
                  </span>
                </div>
                <div className={styles.kpiCard}>
                  <span className={styles.kpiLabel}>Privilege Level</span>
                  <span className={styles.kpiValue}>
                    {user.isRootAdmin ? "Root" : "Admin"}
                  </span>
                  <span className={styles.kpiSub}>
                    {user.isRootAdmin ? "Full console access" : "Sim & moderation"}
                  </span>
                </div>
              </div>
            </section>

            <section className={styles.card}>
              <div className={styles.cardHeader}>
                <div>
                  <h2 className={styles.cardTitle}>Match Simulator Controls</h2>
                  <p className={styles.cardDescription}>
                    Step the live match feed forward with a controlled delivery scenario.
                  </p>
                </div>
                <span className={styles.statusPill}>
                  {match ? `Match: ${match.id}` : "Simulator"}
                </span>
              </div>

              {matchError ? (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", alignItems: "flex-start" }}>
                  <p role="alert" className={styles.errorBar} style={{ width: "100%" }}>
                    {matchError}
                  </p>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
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
                <div className={styles.matchMetaBox}>
                  <div>
                    <p className={styles.matchTitle}>{match.title}</p>
                    <p className={styles.matchDetails}>
                      Status: {match.status} · Cycle {match.cycle} · Innings{" "}
                      {match.currentInnings} · {match.scorecard.runs}/
                      {match.scorecard.wickets} ({match.scorecard.overs} ov)
                    </p>
                  </div>
                  {match.scorecard.target !== null && (
                    <span className={styles.rolePill}>
                      Target {match.scorecard.target}
                    </span>
                  )}
                </div>
              ) : (
                <p className={styles.cardDescription}>Loading match status...</p>
              )}

              <div className={styles.simGrid}>
                {SIMULATE_SCENARIOS.map((scenario) => (
                  <button
                    key={scenario}
                    type="button"
                    disabled={stepping}
                    className={scenarioClassName(scenario)}
                    onClick={() => void handleSimulate(scenario)}
                  >
                    {scenario}
                  </button>
                ))}
              </div>

              {simNotice && (
                <p role="status" className={styles.noticeBar}>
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
              <section className={styles.card}>
                <div className={styles.cardHeader}>
                  <div>
                    <h2 className={styles.cardTitle}>
                      Admins ({admins.length} / {maxAdmins})
                    </h2>
                    <p className={styles.cardDescription}>
                      Manage invited co-admins and generate single-use onboarding links.
                    </p>
                  </div>
                  <span className={`${styles.rolePill} ${styles.rolePillRoot}`}>
                    Root Only
                  </span>
                </div>

                <form onSubmit={handleCreateInvite} className={styles.inviteForm}>
                  <label className={styles.inviteField}>
                    <span className={styles.fieldLabel}>
                      Optional Invitee Email (leave blank for open one-time link)
                    </span>
                    <input
                      type="email"
                      maxLength={254}
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="co-admin@example.com"
                      className={styles.input}
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={busyAdminAction}
                    className={styles.primaryBtn}
                  >
                    Create Invite Link
                  </button>
                </form>

                {createdInviteUrl && (
                  <div className={styles.inviteCallout}>
                    <p className={styles.inviteCalloutLabel}>
                      One-time invite link (shown once):
                    </p>
                    <div className={styles.inviteCalloutRow}>
                      <input
                        type="text"
                        readOnly
                        value={createdInviteUrl}
                        aria-label="One-time invite URL"
                        className={styles.inviteUrlInput}
                      />
                      <button
                        type="button"
                        className={styles.secondaryBtn}
                        onClick={() => void handleCopyInvite()}
                      >
                        {copied ? "Copied" : "Copy Link"}
                      </button>
                    </div>
                  </div>
                )}

                {directoryError && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", alignItems: "flex-start" }}>
                    <p role="alert" className={styles.errorBar} style={{ width: "100%" }}>
                      {directoryError}
                    </p>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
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
                  <p role="alert" className={styles.errorBar}>
                    {adminNotice}
                  </p>
                )}

                <div className={styles.tableWrap}>
                  <table className={styles.rosterTable}>
                    <thead>
                      <tr>
                        <th>Administrator</th>
                        <th>Email</th>
                        <th>Role</th>
                        <th className={styles.thRight}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {admins.map((adm) => (
                        <tr key={adm.id}>
                          <td>
                            <div className={styles.adminCell}>
                              <span className={styles.avatar} aria-hidden="true">
                                {(adm.name || "A").slice(0, 1).toUpperCase()}
                              </span>
                              <span className={styles.adminName}>{adm.name}</span>
                            </div>
                          </td>
                          <td>{adm.email}</td>
                          <td>
                            <span
                              className={`${styles.rolePill} ${
                                adm.isRootAdmin ? styles.rolePillRoot : ""
                              }`}
                            >
                              {adm.isRootAdmin ? "Root" : "Invited"}
                            </span>
                          </td>
                          <td>
                            <div className={styles.actionGroup}>
                              {!adm.isRootAdmin ? (
                                confirmDeleteId === adm.id ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled={busyAdminAction}
                                      className={styles.dangerBtn}
                                      onClick={() => void handleDeleteAdmin(adm.id)}
                                    >
                                      Confirm Delete
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busyAdminAction}
                                      className={styles.secondaryBtn}
                                      onClick={() => setConfirmDeleteId(null)}
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={busyAdminAction}
                                    className={styles.dangerBtn}
                                    onClick={() => setConfirmDeleteId(adm.id)}
                                  >
                                    Delete
                                  </button>
                                )
                              ) : (
                                <span className={styles.cardDescription}>Protected</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {pendingInvites.length > 0 && (
                  <div className={styles.subSection}>
                    <h3 className={styles.subHeading}>
                      Pending Invites ({pendingInvites.length})
                    </h3>
                    <ul className={styles.inviteList}>
                      {pendingInvites.map((inv) => (
                        <li key={inv.id} className={styles.inviteRow}>
                          <div>
                            <p className={styles.inviteEmail}>
                              {inv.email ?? "Open one-time invite"}
                            </p>
                            <p className={styles.inviteExpiry}>
                              Expires {new Date(inv.expiresAt).toLocaleString()}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busyAdminAction}
                            className={styles.dangerBtn}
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
