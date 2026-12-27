"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";
import { TOKEN_STORAGE_KEY } from "@/components/AuthBar";
import { MAX_PASSWORD_LENGTH, sanitizeRedirect } from "@/lib/auth-validation";
import styles from "./auth.module.css";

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
        <h1 className={styles.heading}>Sign In</h1>
        <p className={styles.subtitle}>
          Sign in to place over predictions or access admin controls.
        </p>
      </div>

      <form onSubmit={handleSubmit} className={styles.form}>
        <label className={styles.field}>
          <span className={styles.label}>Email</span>
          <input
            type="email"
            required
            maxLength={254}
            autoComplete="email"
            disabled={submitting}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className={styles.input}
          />
        </label>

        <div className={styles.field}>
          <div className={styles.labelRow}>
            <label htmlFor="login-password" className={styles.label}>
              Password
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
            id="login-password"
            type={showPassword ? "text" : "password"}
            required
            maxLength={MAX_PASSWORD_LENGTH}
            autoComplete="current-password"
            disabled={submitting}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className={styles.input}
          />
        </div>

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
          {submitting ? "Signing In..." : "Sign In"}
        </button>
      </form>

      <footer className={styles.footer}>
        <p className={styles.footerText}>
          New fan?{" "}
          <Link href="/signup" className={styles.footerLink}>
            Create a free fan account
          </Link>
        </p>
        <Link href="/" className={styles.backLink}>
          &larr; Back to Match Centre
        </Link>
      </footer>
    </section>
  );
}

export default function LoginPage() {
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
              <p className={styles.loadingText}>Loading sign in...</p>
            </section>
          }
        >
          <LoginForm />
        </Suspense>
      </main>
    </div>
  );
}
