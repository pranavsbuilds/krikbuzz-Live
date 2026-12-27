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
import styles from "../login/auth.module.css";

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
          KRIKBUZZ <span className={styles.wordmarkAccent}>LIVE</span>
        </p>
        <span className={styles.roleBadge}>Admin Onboarding</span>
        <h1 className={styles.heading}>Accept Admin Invite</h1>
        <p className={styles.subtitle}>
          Redeem your one-time invite link to create an admin account.
        </p>
      </div>

      <form onSubmit={handleSubmit} className={styles.form}>
        {queryToken ? (
          <p className={styles.infoBanner}>
            Invite token attached from your link. Complete your details below to
            activate admin access.
          </p>
        ) : (
          <label className={styles.field}>
            <span className={styles.label}>Invite Token</span>
            <input
              type="text"
              required
              maxLength={256}
              disabled={submitting}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste invite token"
              className={styles.input}
            />
          </label>
        )}

        <label className={styles.field}>
          <span className={styles.label}>Admin Email</span>
          <input
            type="email"
            required
            maxLength={254}
            autoComplete="email"
            disabled={submitting}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@example.com"
            className={styles.input}
          />
        </label>

        <label className={styles.field}>
          <span className={styles.label}>
            Display Name <span className={styles.labelHint}>(2–80 chars)</span>
          </span>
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
            className={styles.input}
          />
        </label>

        <div className={styles.field}>
          <div className={styles.labelRow}>
            <label htmlFor="invite-password" className={styles.label}>
              Password{" "}
              <span className={styles.labelHint}>
                (8+ chars, letter &amp; number)
              </span>
            </label>
            <button
              type="button"
              className={styles.toggleBtn}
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
            className={styles.input}
          />
          {password.length > 0 && (
            <div className={styles.strengthWrap}>
              <div className={styles.strengthBars}>
                {[1, 2, 3, 4].map((level) => (
                  <span
                    key={level}
                    className={styles.strengthBar}
                    style={{
                      background:
                        strength.score >= level
                          ? strength.color
                          : "var(--track-bg)",
                    }}
                  />
                ))}
              </div>
              <p className={styles.strengthText}>
                Strength: {strength.label}
                {strength.suggestions.length > 0 && (
                  <span className={styles.strengthSuggestions}>
                    {" · "}
                    {strength.suggestions.slice(0, 2).join(", ")}
                  </span>
                )}
              </p>
            </div>
          )}
        </div>

        <label className={styles.field}>
          <span className={styles.label}>Confirm Password</span>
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
            className={styles.input}
          />
        </label>

        {error && (
          <p role="alert" className={styles.errorBanner}>
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className={styles.submitBtn}
        >
          {submitting ? "Activating Admin..." : "Activate Admin Account"}
        </button>
      </form>

      <footer className={styles.footer}>
        <p className={styles.footerText}>
          Already have an account?{" "}
          <Link href="/login" className={styles.footerLink}>
            Sign in
          </Link>
        </p>
        <Link href="/" className={styles.backLink}>
          &larr; Back to Match Centre
        </Link>
      </footer>
    </section>
  );
}

export default function AcceptInvitePage() {
  return (
    <div className={styles.page}>
      <header className={styles.topBar}>
        <div className={styles.topBarInner}>
          <Link href="/" className={styles.topBrand}>
            <img
              src="/logo.svg"
              alt="Krikbuzz Live"
              width={28}
              height={28}
              className={styles.topBrandLogo}
            />
            <span>
              KRIKBUZZ <span className={styles.wordmarkAccent}>LIVE</span>
            </span>
          </Link>
          <Link href="/" className={styles.topBackLink}>
            Match Centre
          </Link>
        </div>
      </header>

      <main className={styles.main}>
        <Suspense
          fallback={
            <section className={styles.card}>
              <p className={styles.loadingText}>Loading invite...</p>
            </section>
          }
        >
          <AcceptInviteForm />
        </Suspense>
      </main>
    </div>
  );
}
