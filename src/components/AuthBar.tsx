"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: "fan" | "admin";
  isRootAdmin: boolean;
}

export const TOKEN_STORAGE_KEY = "krikbuzz_token";

export function AuthBar() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    let active = true;
    const token =
      typeof window !== "undefined"
        ? window.localStorage.getItem(TOKEN_STORAGE_KEY)
        : null;

    if (!token) {
      setChecked(true);
      return;
    }

    fetch("/api/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (res) => {
        if (!active) return;
        if (res.ok) {
          const data = (await res.json()) as { user?: AuthUser };
          setUser(data.user ?? null);
        } else if (res.status === 401) {
          window.localStorage.removeItem(TOKEN_STORAGE_KEY);
          setUser(null);
        }
      })
      .catch(() => {
        // Keep existing local state on transient network error
      })
      .finally(() => {
        if (active) setChecked(true);
      });

    return () => {
      active = false;
    };
  }, []);

  const handleSignOut = () => {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
      window.dispatchEvent(new Event("krikbuzz-auth-change"));
    }
    setUser(null);
  };

  if (!checked) {
    return null;
  }

  if (user) {
    const roleLabel = user.isRootAdmin
      ? "Root Admin"
      : user.role === "admin"
        ? "Admin"
        : "Fan";
    const profileHref = user.role === "admin" ? "/admin" : "/profile";

    return (
      <div className="auth-bar">
        <Link
          href={profileHref}
          className="auth-user-pill auth-user-link"
          title={user.role === "admin" ? `Open Admin Console (${user.email})` : `Open Fan Profile (${user.email})`}
          aria-label={`${user.name} — open ${user.role === "admin" ? "admin console" : "fan profile"}`}
        >
          <span className="auth-user-dot" aria-hidden="true" />
          <span>{user.name}</span>
          <span className="auth-role-tag">· {roleLabel}</span>
        </Link>
        <button type="button" className="mini-btn" onClick={handleSignOut}>
          Sign Out
        </button>
      </div>
    );
  }

  return (
    <div className="auth-bar">
      <Link href="/login" className="mini-btn">
        Sign In
      </Link>
      <Link href="/signup" className="mini-btn mini-btn-accent">
        Sign Up
      </Link>
    </div>
  );
}
