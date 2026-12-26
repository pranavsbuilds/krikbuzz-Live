"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { TOKEN_STORAGE_KEY } from "@/components/AuthBar";
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  getPasswordStrengthInfo,
  validatePasswordStrength,
} from "@/lib/auth-validation";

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

function AcceptInviteForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryToken = searchParams.get("token") ?? "";

  const [token, setToken] = useState(queryToken);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const strength = getPasswordStrengthInfo(password);

  useEffect(() => {
    if (queryToken) {
      setToken(queryToken);
    }
  }, [queryToken]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!EMAIL_RE.test(email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }
    if (name.trim().length < 2) {
      setError("Display name must be at least 2 characters.");
      return;
    }
    const pwCheck = validatePasswordStrength(password);
    if (!pwCheck.valid) {
      setError(pwCheck.message);
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/accept-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: token.trim(),
          email: email.trim().toLowerCase(),
          name: name.trim(),
          password,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        error?: string;
      };
      if (res.status === 429) {
        setError("Too many attempts. Please wait a moment and try again.");
        return;
      }
      if (!res.ok || !data.token) {
        setError(data.error ?? "Failed to accept invite.");
        return;
      }
      window.localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      router.push("/admin");
    } catch {
      setError("Unable to connect. Please check your network and try again.");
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
              disabled={submitting}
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
            disabled={submitting}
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
            disabled={submitting}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Match Ops"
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
            <label htmlFor="invite-password" className="muted">
              Password (8+ chars, letter &amp; number)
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
            id="invite-password"
            type={showPassword ? "text" : "password"}
            required
            minLength={MIN_PASSWORD_LENGTH}
            maxLength={MAX_PASSWORD_LENGTH}
            autoComplete="new-password"
            disabled={submitting}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 8 characters"
            style={INPUT_STYLE}
          />
          {password.length > 0 && (
            <div style={{ marginTop: "0.2rem" }}>
              <div style={{ display: "flex", gap: "0.25rem", marginBottom: "0.2rem" }}>
                {[1, 2, 3, 4].map((level) => (
                  <span
                    key={level}
                    style={{
                      flex: 1,
                      height: "4px",
                      borderRadius: "999px",
                      background:
                        strength.score >= level ? strength.color : "var(--border)",
                    }}
                  />
                ))}
              </div>
              <p className="muted" style={{ fontSize: "0.75rem", color: strength.color }}>
                Strength: {strength.label}
                {strength.suggestions.length > 0 && (
                  <span style={{ color: "var(--muted)" }}>
                    {" · "}
                    {strength.suggestions.slice(0, 2).join(", ")}
                  </span>
                )}
              </p>
            </div>
          )}
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
          <span className="muted">Confirm Password</span>
          <input
            type={showPassword ? "text" : "password"}
            required
            minLength={MIN_PASSWORD_LENGTH}
            maxLength={MAX_PASSWORD_LENGTH}
            autoComplete="new-password"
            disabled={submitting}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter password"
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
