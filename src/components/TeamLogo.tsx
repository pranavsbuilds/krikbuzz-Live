"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { TEAM_LIST, type TeamConfig } from "@/lib/krikbuzzAssets";

export interface TeamLogoProps {
  team?: string | null;
  size?: "sm" | "md" | "lg";
  className?: string;
}

function resolveTeam(team?: string | null): TeamConfig | null {
  if (!team) return null;
  const key = team.trim().toLowerCase();
  if (!key) return null;
  return (
    TEAM_LIST.find(
      (cfg) =>
        cfg.id.toLowerCase() === key ||
        cfg.shortName.toLowerCase() === key ||
        cfg.name.toLowerCase() === key,
    ) ?? null
  );
}

function deriveInitials(team?: string | null): string {
  if (!team) return "KB";
  const cleaned = team.trim();
  if (!cleaned) return "KB";
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 1) {
    return words[0].slice(0, 3).toUpperCase();
  }
  return words
    .map((w) => w[0])
    .join("")
    .slice(0, 3)
    .toUpperCase();
}

export function TeamLogo({ team, size = "md", className }: TeamLogoProps) {
  const cfg = resolveTeam(team);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [team]);

  const sizeClass = size === "sm" ? "sm" : size === "lg" ? "lg" : "";
  const isFallback = !cfg || failed;
  const classes = [
    "team-logo-wrap",
    sizeClass,
    isFallback ? "is-fallback" : "",
    !cfg ? "is-unknown" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const style = {
    "--team-color": cfg ? cfg.color : "var(--outline)",
  } as CSSProperties;

  if (!cfg) {
    const label = team?.trim() || "Team";
    return (
      <span
        className={classes}
        style={style}
        role="img"
        aria-label={label}
        title={label}
      >
        <span className="team-logo-fallback team-logo-shield" aria-hidden="true">
          <svg
            className="team-logo-shield-svg"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M12 2.5L4.5 5.6v5.8c0 4.8 3.2 8.9 7.5 10.1 4.3-1.2 7.5-5.3 7.5-10.1V5.6L12 2.5z"
              fill="#DBEAFE"
              stroke="#1E40AF"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
          <span className="team-logo-shield-text">{deriveInitials(team)}</span>
        </span>
      </span>
    );
  }

  return (
    <span className={classes} style={style} title={cfg.name}>
      {!failed && (
        <img
          src={cfg.logo}
          alt={cfg.name}
          className="team-logo-img"
          onError={() => setFailed(true)}
        />
      )}
      <span
        className="team-logo-fallback"
        style={{ background: cfg.color, color: cfg.ink }}
        aria-hidden={!failed}
      >
        {cfg.shortName}
      </span>
    </span>
  );
}
