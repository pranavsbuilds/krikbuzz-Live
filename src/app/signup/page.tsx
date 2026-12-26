"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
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

export default function SignupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const strength = getPasswordStrengthInfo(password);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (name.trim().length < 2) {
      setError("Display name must be at least 2 characters.");
      return;
    }
    if (!EMAIL_RE.test(email.trim())) {
      setError("Please enter a valid email address.");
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
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim().toLowerCase(),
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
        setError(data.error ?? "Sign up failed.");
        return;
      }
      window.localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      router.push("/");
    } catch {
      setError("Unable to connect. Please check your network and try again.");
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
          <h1 style={{ fontSize: "1.2rem", marginBottom: "0.3rem" }}>
            Fan Sign Up
          </h1>
          <p className="muted" style={{ marginBottom: "1rem" }}>
            Create a fan account to predict over scores and climb the live
            leaderboard.
          </p>

          <form
            onSubmit={handleSubmit}
            style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}
          >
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
                placeholder="Rohit Fan"
                style={INPUT_STYLE}
              />
            </label>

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
                placeholder="fan@example.com"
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
                <label htmlFor="signup-password" className="muted">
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
                id="signup-password"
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
              {submitting ? "Creating Account..." : "Create Fan Account"}
            </button>
          </form>

          <p className="muted" style={{ marginTop: "1rem" }}>
            Already have an account?{" "}
            <Link href="/login" style={{ color: "var(--accent)" }}>
              Sign in
            </Link>
          </p>
        </section>
      </main>
    </div>
  );
}
