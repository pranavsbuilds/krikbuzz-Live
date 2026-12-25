"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { TOKEN_STORAGE_KEY } from "@/components/AuthBar";

const INPUT_STYLE: React.CSSProperties = {
  width: "100%",
  padding: "0.6rem 0.75rem",
  borderRadius: "0.5rem",
  border: "1px solid var(--border)",
  background: "var(--surface-elevated)",
  color: "var(--text)",
  fontSize: "0.95rem",
};

function AcceptInviteForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryToken = searchParams.get("token") ?? "";

  const [token, setToken] = useState(queryToken);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (queryToken) {
      setToken(queryToken);
    }
  }, [queryToken]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/accept-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, email, name, password }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        error?: string;
      };
      if (!res.ok || !data.token) {
        setError(data.error ?? "Failed to accept invite");
        return;
      }
      window.localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      router.push("/admin");
    } catch {
      setError("Network error while accepting invite");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="card">
      <h1 style={{ fontSize: "1.2rem", marginBottom: "0.3rem" }}>
        Accept Admin Invite
      </h1>
      <p className="muted" style={{ marginBottom: "1rem" }}>
        Redeem your one-time invite link to create an admin account.
      </p>

      <form
        onSubmit={handleSubmit}
        style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}
      >
        {!queryToken && (
          <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
            <span className="muted">Invite Token</span>
            <input
              type="text"
              required
              maxLength={256}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste invite token"
              style={INPUT_STYLE}
            />
          </label>
        )}

        <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
          <span className="muted">Admin Email</span>
          <input
            type="email"
            required
            maxLength={254}
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@example.com"
            style={INPUT_STYLE}
          />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
          <span className="muted">Display Name (2–80 chars)</span>
          <input
            type="text"
            required
            minLength={2}
            maxLength={80}
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Match Ops"
            style={INPUT_STYLE}
          />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
          <span className="muted">Password (8–128 chars)</span>
          <input
            type="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 8 characters"
            style={INPUT_STYLE}
          />
        </label>

        {error && (
          <p
            role="alert"
            style={{ color: "#fca5a5", fontSize: "0.85rem", fontWeight: 600 }}
          >
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="pill-btn pill-btn-active"
          style={{ padding: "0.65rem 1rem", fontSize: "0.9rem" }}
        >
          {submitting ? "Activating Admin..." : "Activate Admin Account"}
        </button>
      </form>

      <p className="muted" style={{ marginTop: "1rem" }}>
        Already have an account?{" "}
        <Link href="/login" style={{ color: "var(--accent)" }}>
          Sign in
        </Link>
      </p>
    </section>
  );
}

export default function AcceptInvitePage() {
  return (
    <div className="app-shell">
      <header className="top-bar">
        <Link
          href="/"
          className="brand"
          style={{ textDecoration: "none", color: "var(--text)" }}
        >
          Krikbuzz Live
        </Link>
        <Link
          href="/"
          className="mini-btn"
          style={{ textDecoration: "none", color: "var(--text)" }}
        >
          Live Match
        </Link>
      </header>

      <main className="main-content">
        <Suspense
          fallback={
            <section className="card">
              <p className="muted">Loading invite...</p>
            </section>
          }
        >
          <AcceptInviteForm />
        </Suspense>
      </main>
    </div>
  );
}
