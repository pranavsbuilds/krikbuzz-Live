"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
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

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        user?: { role?: string };
        error?: string;
      };
      if (!res.ok || !data.token) {
        setError(data.error ?? "Sign in failed");
        return;
      }
      window.localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      router.push(data.user?.role === "admin" ? "/admin" : "/");
    } catch {
      setError("Network error while signing in");
    } finally {
      setSubmitting(false);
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
        <section className="card">
          <h1 style={{ fontSize: "1.2rem", marginBottom: "0.3rem" }}>Sign In</h1>
          <p className="muted" style={{ marginBottom: "1rem" }}>
            Sign in to place over predictions or access admin controls.
          </p>

          <form
            onSubmit={handleSubmit}
            style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
              <span className="muted">Email</span>
              <input
                type="email"
                required
                maxLength={254}
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                style={INPUT_STYLE}
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
              <span className="muted">Password</span>
              <input
                type="password"
                required
                maxLength={128}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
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
              {submitting ? "Signing In..." : "Sign In"}
            </button>
          </form>

          <p className="muted" style={{ marginTop: "1rem" }}>
            New fan?{" "}
            <Link href="/signup" style={{ color: "var(--accent)" }}>
              Create a free fan account
            </Link>
          </p>
        </section>
      </main>
    </div>
  );
}
