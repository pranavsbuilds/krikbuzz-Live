# Implementation Plan — Krikbuzz Live Blue Broadcast UI Redesign

## 1. Background

Krikbuzz Live's existing UI (`src/app/globals.css`, `src/app/page.tsx`, and screen panels/routes) uses a flat dark-navy prototype with green accents, inline styles, no brand mark, no team crests, and a placeholder Fan Chat tab. The user supplied the **Blue Broadcast** theme & IPL 2027 team logo package (`krikbuzz-live-assets-package.zip`) and selected **Concept 2: Stumps & Buzz Bolt** as the brand logo SVG.

This redesign applies the **60:30:10 color rule** across every screen in parallel via a `/swarm` team, adds offline-resilient team crests, and builds the complete Fan Chat + Moderation Admin UI matching `origin/feat/fan-chat-moderation`'s API contracts — all within a 1-hour deadline and without breaking any backend/WebSocket contracts or existing tests.

## 2. Core Model (60:30:10 Blue Broadcast + Brand Identity)

```text
+-------------------------------------------------------------------+
|  60% DOMINANT — Deep Midnight Blue Canvas                         |
|    --bg: #060e20   --bg-subtle: #09152e                           |
+-------------------------------------------------------------------+
|  30% SECONDARY — Light-Dark Blue Broadcast Surfaces               |
|    --surface: #0d1c3d   --surface-elevated: #132752               |
|    --surface-hover: #1a3369   --border: #1e3a73 (#2d5199 strong)  |
|    --text: #f8fafc   --text-secondary: #dbeafe   --muted: #93b4dc |
+-------------------------------------------------------------------+
|  10% ACCENT — Broadcast Blue + Semantic Cricket States            |
|    --accent: #3b82f6   --accent-hover: #2563eb                    |
|    --accent-bright: #38bdf8   --accent-soft: rgba(59,130,246,.18) |
|    Semantic only: Live/Wicket #ef4444, Four #22c55e,              |
|                   Six #a855f7, Extra #f59e0b                      |
+-------------------------------------------------------------------+
```

**Brand Mark:** Concept 2 — *Stumps & Buzz Bolt* (`public/logo.svg` & `src/app/icon.svg`), adapted to Blue Broadcast (`#0d1c3d` badge, `#1e3a73` border, `#f8fafc`/`#93b4dc` stumps, `#38bdf8` bails, `#3b82f6` lightning bolt).

**Team Logos:** `src/lib/krikbuzzAssets.ts` + reusable `src/components/TeamLogo.tsx` rendering official 500×500 PNGs (`referrerPolicy="no-referrer"`) with automatic `onError` fallback to local `/logos-fallback/<teamId>.svg` crests and team-colored initials.

**Zero-Collision Parallel Swarm Ownership:**
Each author owns strictly disjoint files and may add a co-located `*.module.css` file so workers never collide on `src/app/globals.css`.

## 3. What Is Being Removed / Replaced

| Target | Action | Reason |
| --- | --- | --- |
| Old emerald-accent `:root` tokens (`#0b1220`, `#22c55e` primary) in `src/app/globals.css` | Replace | Superseded by 60:30:10 Blue Broadcast tokens (`src/app/blue-broadcast-theme.css`) |
| Placeholder Fan Chat div inside `src/app/page.tsx` | Replace | Replaced with `<FanChatPanel matchId={matchId} />` |
| Unbranded text-only headers on `/`, `/login`, `/signup`, `/accept-invite`, `/admin` | Upgrade | Replaced with Concept 2 SVG logo lockup and cohesive Blue Broadcast layout |

## 4. Proposed Changes by Swarm Owner

1. **`design-system` (`gemini-helium-high`) — Global Tokens, Brand, Shell**
   - `public/logo.svg` & `src/app/icon.svg` — Concept 2 Stumps & Buzz Bolt adapted to Blue Broadcast palette.
   - `src/components/TeamLogo.tsx` — Typed `<TeamLogo teamId/shortName/name size />` with `onError` fallback chain (PNG URL → `/logos-fallback/<id>.svg` → colored initials).
   - `src/app/globals.css` — Imports `blue-broadcast-theme.css` tokens, upgrades typography, responsive layout (`max-width: 1120px` broadcast shell on desktop with clean bottom nav on mobile / top or side segmented nav on desktop), shared `.card`, `.btn-*`, `.input`, `.badge`, `.live-pill`, `.tab-nav`, subtle stadium-light hero gradient, and accessibility focus rings (`--accent-bright`).
   - `src/app/layout.tsx` — Updates `themeColor` to `#060e20` and clean metadata.
   - `src/components/AuthBar.tsx` — Polished compact account pill / sign-in trigger using Blue Broadcast tokens.
   - `src/components/LiveNowBanner.tsx` — Broadcast ticker bar with live pulse indicator, `TeamLogo` crests for active fixtures, crisp score alignment.
   - `src/app/page.tsx` — Branded top bar with `/logo.svg`, dramatic radial Blue Broadcast scoreboard hero with `TeamLogo` crests & tabular numerals, responsive tab bar, mounts `<FanChatPanel matchId={matchId} />`.

2. **`screen-feed` (`gemini-helium-medium`) — Live Feed & Tournament Queue**
   - `src/components/MatchFeedPanel.tsx` (+ optional `MatchFeedPanel.module.css`) — Crisp over-by-over collapsible feed, outcome pills (`--four-*`, `--six-*`, `--live-*`, `--extra-*`), innings switcher, replay controls, empty/loading states.
   - `src/components/TournamentQueueBar.tsx` (+ optional `TournamentQueueBar.module.css`) — Horizontal live/bracket chips with `TeamLogo` crests, upcoming season queue cards, clear active/queued borders in `--accent-bright`.

3. **`screen-predict` (`gemini-helium-medium`) — Predictions & Leaderboard**
   - `src/components/PredictionsPanel.tsx` (+ optional `PredictionsPanel.module.css`) — Engaging over-prediction picker, lock timer badge, user picks ledger, live leaderboard table with rank medals/highlights, clean sign-in callout.

4. **`screen-chat` (`gemini-helium-medium`) — Fan Chat (Moderation-Ready)**
   - `src/components/FanChatPanel.tsx` (+ optional `FanChatPanel.module.css`) — NEW component matching `origin/feat/fan-chat-moderation`'s exact API/WS contract (`GET/POST /api/matches/:id/chat`, `chat_message` WS events, scope toggle `tournament`/`match`, cycle dividers, strike/moderation rejection notices, rate-limit countdown, blocked state, sign-in CTA, 280-char counter). Gracefully displays a calm "Connecting / Fan Chat backend not enabled yet" empty state on 404/501 so it works cleanly both before and after `feat/fan-chat-moderation` merges.

5. **`screen-ask` (`gemini-helium-medium`) — Ask the Match AI**
   - `src/components/AskMatchPanel.tsx` (+ optional `AskMatchPanel.module.css`) — Polished AI broadcast studio aesthetic, season/round selector, per-match thread list, clickable starter question chips, grounded answer bubbles with source badges, crisp composer.

6. **`screen-auth` (`gemini-helium-medium`) — Auth Screens**
   - `src/app/login/page.tsx`, `src/app/signup/page.tsx`, `src/app/accept-invite/page.tsx` (+ optional `src/app/login/auth.module.css` imported by all three) — Cohesive split/centered Blue Broadcast auth cards featuring `/logo.svg`, inline validation messages, clear password/error states, links back to Match Centre.

7. **`screen-admin` (`gemini-helium-medium`) — Admin Console & Moderation**
   - `src/app/admin/page.tsx` (+ optional `src/app/admin/admin.module.css`) — Branded admin console with root-admin controls, invite manager, active admins table, and mounted `<ModerationAdminCard />`.
   - `src/components/ModerationAdminCard.tsx` (+ optional `ModerationAdminCard.module.css`) — NEW component matching `origin/feat/fan-chat-moderation`'s exact moderation API contract (flagged offenders, strike counts, recent moderation events, block/unblock actions). Gracefully handles 404/501 if moderation routes are not yet merged on this branch.

8. **`verifier` (`gemini-hydrogen-high`) — Independent QA & Build Gate**
   - Read-only verification across all modified/created files: confirms 60:30:10 Blue Broadcast token consistency, Concept 2 logo wiring, `TeamLogo` usage, zero broken imports/contracts, and runs `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`.

## 5. File Change Summary

| File | Action | Owner | Summary |
| --- | --- | --- | --- |
| `public/logos-fallback/*.svg` | CREATE (staged) | coordinator | 8 offline IPL team SVG crests |
| `src/app/blue-broadcast-theme.css` | CREATE (staged) | coordinator | Uploaded Blue Broadcast token reference |
| `src/lib/krikbuzzAssets.ts` | CREATE (staged) | coordinator | Typed team metadata, logos & theme tokens |
| `public/logo.svg`, `src/app/icon.svg` | CREATE | `design-system` | Concept 2 Stumps & Buzz Bolt logo (Blue Broadcast) |
| `src/components/TeamLogo.tsx` | CREATE | `design-system` | Reusable team crest with PNG→SVG→initials fallback |
| `src/app/globals.css`, `src/app/layout.tsx`, `src/app/page.tsx` | MODIFY | `design-system` | 60:30:10 theme, responsive broadcast shell, hero, tabs |
| `src/components/AuthBar.tsx`, `src/components/LiveNowBanner.tsx` | MODIFY | `design-system` | Cohesive header auth pill & live ticker with team crests |
| `src/components/MatchFeedPanel.tsx`, `src/components/TournamentQueueBar.tsx` | MODIFY | `screen-feed` | Blue Broadcast feed & queue bar with team crests |
| `src/components/PredictionsPanel.tsx` | MODIFY | `screen-predict` | Blue Broadcast predictions picker & leaderboard |
| `src/components/FanChatPanel.tsx` | CREATE | `screen-chat` | Full moderation-ready Fan Chat UI (contract-matched) |
| `src/components/AskMatchPanel.tsx` | MODIFY | `screen-ask` | Blue Broadcast Ask AI panel & threads |
| `src/app/login/page.tsx`, `src/app/signup/page.tsx`, `src/app/accept-invite/page.tsx` | MODIFY | `screen-auth` | Branded auth pages with Concept 2 logo |
| `src/app/admin/page.tsx`, `src/components/ModerationAdminCard.tsx` | MODIFY / CREATE | `screen-admin` | Branded admin console + moderation dashboard |
| `src/app/simulator-test/page.tsx` | KEEP | — | Internal dev harness left untouched for 1-hour deadline |

## 6. Verification Checklist

1. `npm run typecheck` passes with 0 errors.
2. `npm run lint` passes with 0 errors.
3. `npm test` passes (all 26+ test files, 162+ tests).
4. `npm run build` succeeds (`next build && tsc -p tsconfig.server.json`).
5. No remaining primary emerald (`#22c55e`) button/focus accents outside semantic `.badge-four` / success states.
6. Concept 2 SVG logo renders cleanly in header, auth pages, admin header, and favicon (`src/app/icon.svg`).
7. `TeamLogo` renders official PNG URLs with `referrerPolicy="no-referrer"` and falls back cleanly to `/logos-fallback/<id>.svg`.
8. `FanChatPanel` and `ModerationAdminCard` render gracefully without uncaught errors on 404/501 before `feat/fan-chat-moderation` merges, and match its exact REST/WS contract once merged.
