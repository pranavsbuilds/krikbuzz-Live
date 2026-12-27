"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { TOKEN_STORAGE_KEY } from "@/components/AuthBar";
import styles from "@/app/login/auth.module.css";

interface ProfileUser {
  id: string;
  email: string;
  name: string;
  role: "fan" | "admin";
  isRootAdmin: boolean;
}

export default function ProfilePage() {
  const router = useRouter();
  const [user, setUser] = useState<ProfileUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setLoadError(null);

    const token =
      typeof window !== "undefined"
        ? window.localStorage.getItem(TOKEN_STORAGE_KEY)
        : null;

    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }

    try {
      const res = await fetch("/api/auth/me", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        window.localStorage.removeItem(TOKEN_STORAGE_KEY);
        setUser(null);
        return;
      }
      if (!res.ok) {
        setLoadError(`Could not load your profile (${res.status}). Please retry.`);
        return;
      }
      const data = (await res.json()) as { user?: ProfileUser };
      setUser(data.user ?? null);
    } catch {
      setLoadError("Unable to reach the server. Please check your connection and retry.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const handleSignOut = () => {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
      window.dispatchEvent(new Event("krikbuzz-auth-change"));
    }
    router.push("/");
  };

  return (
    <div className={styles.page}>
      <header className={styles.topBar}>
        <Link href="/" className={styles.brand}>
          <img src="/logo.svg" alt="Krikbuzz Live" width={28} height={28} />
          <span className={styles.brandText}>
            KRIKBUZZ <span className={styles.wordmarkAccent}>LIVE</span>
          </span>
        </Link>
        <Link href="/" className={styles.navPill}>
          Match Centre
        </Link>
      </header>

      <main className={styles.main}>
        <section className={styles.card}>
          <div className={styles.brandHeader}>
            <div className={styles.logoWrap}>
              <img
                src="/logo.svg"
                alt="Krikbuzz Live"
                width={48}
                height={48}
                className={styles.logoImg}
              />
            </div>
            <p className={styles.wordmark}>
              KRIKBUZZ <span className={styles.wordmarkAccent}>PROFILE</span>
            </p>
            <h1 className={styles.heading}>
              {loading
                ? "Loading profile…"
                : loadError
                  ? "Profile Unavailable"
                  : user
                    ? user.name
                    : "Sign In Required"}
            </h1>
            {user && !loadError && <p className={styles.subtitle}>{user.email}</p>}
          </div>

          {loading ? (
            <p className={styles.subtitle} style={{ textAlign: "center" }}>
              Checking your account session…
            </p>
          ) : loadError ? (
            <div className={styles.form}>
              <p className={styles.errorBanner} role="alert">
                {loadError}
              </p>
              <button
                type="button"
                className={styles.submitBtn}
                onClick={() => void loadProfile()}
              >
                Retry
              </button>
              <Link
                href="/"
                className="btn-secondary"
                style={{ textAlign: "center", textDecoration: "none", padding: "11px 16px" }}
              >
                ← Back to Match Centre
              </Link>
            </div>
          ) : !user ? (
            <div className={styles.form}>
              <p className={styles.infoBanner}>
                Sign in to view your fan profile, predictions, and live chat access.
              </p>
              <Link
                href="/login?redirect=/profile"
                className={styles.submitBtn}
                style={{ textAlign: "center", textDecoration: "none" }}
              >
                Sign In
              </Link>
              <Link href="/signup" className={styles.footerLink} style={{ textAlign: "center" }}>
                Create a free fan account
              </Link>
            </div>
          ) : (
            <div className={styles.form}>
              <div
                style={{
                  display: "grid",
                  gap: "10px",
                  padding: "14px",
                  borderRadius: "var(--radius-md)",
                  border: "1.5px solid var(--outline)",
                  background: "var(--surface-subtle)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span className={styles.label}>Role</span>
                  <span className="badge-info">
                    {user.isRootAdmin ? "Root Admin" : user.role === "admin" ? "Admin" : "Fan"}
                  </span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span className={styles.label}>Display Name</span>
                  <strong style={{ color: "var(--text-primary)", fontSize: "0.9rem" }}>{user.name}</strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span className={styles.label}>Email</span>
                  <span style={{ color: "var(--text-secondary)", fontSize: "0.85rem", overflowWrap: "anywhere" }}>{user.email}</span>
                </div>
              </div>

              {user.role === "admin" && (
                <Link href="/admin" className={styles.submitBtn} style={{ textAlign: "center", textDecoration: "none" }}>
                  Open Admin Console
                </Link>
              )}

              <Link
                href="/"
                className="btn-secondary"
                style={{ textAlign: "center", textDecoration: "none", padding: "11px 16px" }}
              >
                ← Back to Match Centre
              </Link>

              <button
                type="button"
                onClick={handleSignOut}
                className="btn-danger"
                style={{ width: "100%", padding: "11px 16px" }}
              >
                Sign Out
              </button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
