"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";
import { TOKEN_STORAGE_KEY } from "@/components/AuthBar";
import { MAX_PASSWORD_LENGTH, sanitizeRedirect } from "@/lib/auth-validation";

const INPUT_STYLE: React.CSSProperties = {
  width: "100%",
  padding: "0.6rem 0.75rem",
  borderRadius: "0.5rem",
  border: "1px solid var(--border)",
  background: "var(--surface-elevated)",
  color: "var(--text)",
  fontSize: "0.95rem",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!EMAIL_RE.test(email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        user?: { role?: string };
        error?: string;
      };
      if (res.status === 429) {
        setError("Too many attempts. Please wait a moment and try again.");
        return;
      }
      if (!res.ok || !data.token) {
        setError(data.error ?? "Invalid email or password.");
        return;
      }
      window.localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      const defaultTarget = data.user?.role === "admin" ? "/admin" : "/";
      const target = sanitizeRedirect(searchParams.get("redirect"), defaultTarget);
      router.push(target);
    } catch {
      setError("Unable to connect. Please check your network and try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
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
            disabled={submitting}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            style={INPUT_STYLE}
          />
        </label>

        <div style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <label htmlFor="login-password" className="muted">
              Password
            </label>
            <button
              type="button"
              className="mini-btn"
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          <input
            id="login-password"
            type={showPassword ? "text" : "password"}
            required
            maxLength={MAX_PASSWORD_LENGTH}
            autoComplete="current-password"
            disabled={submitting}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            style={INPUT_STYLE}
          />
        </div>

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
  );
}

export default function LoginPage() {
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
              <p className="muted">Loading sign in...</p>
            </section>
          }
        >
          <LoginForm />
        </Suspense>
      </main>
    </div>
  );
}
