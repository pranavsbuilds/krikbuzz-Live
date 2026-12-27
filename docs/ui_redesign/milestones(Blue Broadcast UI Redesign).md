# Milestones — Krikbuzz Live Blue Broadcast UI Redesign (1-Hour Swarm Execution)

Model assignments follow `.agents/skills/prompt-to-plan/references/models.md` (all 8 Gemini Helium/Hydrogen models verified at 93% quota). Using **Gemini Helium** across authoring lanes gives 40%+ fewer output tokens and up to 2× faster turns; **Gemini Hydrogen (High)** runs independent verification.

## Parallel Swarm Waves

- **Stage 0 (Coordinator — Done):** Extract uploaded `krikbuzz-live-assets-package.zip` into `public/logos-fallback/`, `src/app/blue-broadcast-theme.css`, and `src/lib/krikbuzzAssets.ts`.
- **Wave 1 (All 7 Authors in Parallel, ~20–30 min):** Zero shared file collisions — each author owns disjoint files (+ optional co-located `*.module.css`).
- **Wave 2 (Verifier Gate, ~10 min):** Independent `verifier` checks token adherence, logo wiring, imports, and runs `typecheck`, `lint`, `test`, `build`. Any defect is bounced back to the owning author.
- **Wave 3 (Coordinator Final Check):** Review summary, confirm clean git status, report to user.

---

## Summary Table

| # | Milestone / Worker | Status | Model | Owned Files |
| --- | --- | --- | --- | --- |
| 0 | Stage uploaded assets & docs | ✅ Done | Coordinator | `public/logos-fallback/*.svg`, `src/app/blue-broadcast-theme.css`, `src/lib/krikbuzzAssets.ts`, `docs/ui_redesign/*` |
| 1 | `design-system` — Theme tokens, Concept 2 logo, `TeamLogo`, shell & hero | ✅ Done | **Gemini Helium (High)** | `public/logo.svg`, `src/app/icon.svg`, `src/components/TeamLogo.tsx`, `src/app/globals.css`, `src/app/layout.tsx`, `src/app/page.tsx`, `src/components/AuthBar.tsx`, `src/components/LiveNowBanner.tsx` |
| 2 | `screen-feed` — Live Feed & Tournament Queue | ✅ Done | **Gemini Helium (Medium)** | `src/components/MatchFeedPanel.tsx`, `src/components/TournamentQueueBar.tsx` (+ `*.module.css`) |
| 3 | `screen-predict` — Predictions & Leaderboard | ✅ Done | **Gemini Helium (Medium)** | `src/components/PredictionsPanel.tsx` (+ `*.module.css`) |
| 4 | `screen-chat` — Fan Chat Panel (moderation-ready) | ✅ Done | **Gemini Helium (Medium)** | `src/components/FanChatPanel.tsx` (+ `*.module.css`) |
| 5 | `screen-ask` — Ask the Match AI Panel | ✅ Done | **Gemini Helium (Medium)** | `src/components/AskMatchPanel.tsx` (+ `*.module.css`) |
| 6 | `screen-auth` — Login, Signup & Accept Invite | ✅ Done | **Gemini Helium (Medium)** | `src/app/login/page.tsx`, `src/app/signup/page.tsx`, `src/app/accept-invite/page.tsx` (+ `src/app/login/auth.module.css`) |
| 7 | `screen-admin` — Admin Console & Moderation Card | ✅ Done | **Gemini Helium (Medium)** | `src/app/admin/page.tsx`, `src/components/ModerationAdminCard.tsx` (+ `*.module.css`) |
| 8 | `verifier` — Full QA & Build Verification Gate | ✅ Done | **Gemini Hydrogen (High)** | Read-only audit + `npm run typecheck && npm run lint && npm test && npm run build` |

---

## Gate Checklist (Wave 2)

- [x] `npm run typecheck` exits 0
- [x] `npm run lint` exits 0
- [x] `npm test` exits 0 (all tests pass)
- [x] `npm run build` exits 0 (`next build && tsc -p tsconfig.server.json`)
- [x] 60:30:10 Blue Broadcast tokens used consistently across all screens
- [x] Concept 2 Stumps & Buzz Bolt SVG logo present in `public/logo.svg`, `src/app/icon.svg`, top bar, auth pages, and admin page
- [x] `TeamLogo` used wherever IPL teams appear (hero, ticker, queue bar)
- [x] `FanChatPanel` & `ModerationAdminCard` match `origin/feat/fan-chat-moderation` contracts and degrade gracefully on 404/501
