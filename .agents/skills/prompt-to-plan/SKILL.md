---
name: prompt-to-plan
description: >
  Convert a large, overly detailed or multi-part user feature request into a structured
  implementation plan, optional security audit, milestone execution map with Gemini Helium
  and Hydrogen model recommendations and verification gates, and persisted workspace rules.
  Tailored for Next.js + Supabase projects. Use this skill whenever a user brings a complex
  request with multiple bugs, removals, new features, and security concerns bundled together.
---

# Prompt-to-Plan Workflow (Next.js + Supabase)

Use this skill when the user's request is large and multi-dimensional — involving bug fixes,
feature additions, removals, and security concerns all at once. The goal is to impose structure
before a single line of code is written.

---

## Step 1 — Deep Research Before Anything Else

Run codebase research in parallel across all affected areas simultaneously:

- All Next.js App Router pages & layouts (`src/app/**/page.tsx` or `app/**/page.tsx`) and API routes (`**/api/**/route.ts`)
- All relevant components and Server Actions named in the request
- All utility/lib files touched by the feature area (including Supabase browser/server clients, e.g. `lib/supabase/*` or `utils/supabase/*`)
- Supabase Edge Functions (`supabase/functions/**`), if backend edge logic is involved
- Supabase migrations, schema definitions, RLS policies, and Storage bucket setup (`supabase/migrations/*.sql`, `supabase/config.toml`)
- Next.js `middleware.ts` (session refresh, route protection, redirects)
- Existing `docs/` folder for prior implementation plans and repo conventions (`AGENTS.md`, `README.md`)
- `package.json` (and any `supabase/functions/**/deno.json` or import maps) for dependencies
- `.env.example` / `.env.local` for environment variable awareness (never commit or expose secrets)

**Do not write a single line of code or plan until research is complete.**

### External Dependencies & Subscription Check
Before writing the plan or milestones, explicitly check for and document any external requirements, such as:
- Supabase plan/tier requirements (Free vs. Pro for PITR, higher quotas, log retention, custom domains, etc.) and required Postgres extensions (e.g. `pgcrypto`, `pg_cron`, `pg_net`)
- Custom SMTP / email provider configuration (Resend, Postmark, SendGrid, etc.) for production auth emails and notifications
- Supabase Auth settings (Site URL, Redirect URL allowlist, OAuth provider credentials, email templates)
- Hosting/DNS or third-party API credentials (e.g. Vercel environment variables, webhook secrets)

---

## Step 2 — Identify What Is Broken vs. What Is New

Split the user's request into three clean lists:

- **Removals** — things being deleted entirely (e.g. deprecated flows, dead routes, hardcoded values)
- **Fixes** — bugs with a root cause already identified
- **New Features** — net-new flows, pages, Server Actions, API routes, migrations, or Edge Functions

This separation prevents mixing fix logic with feature logic during planning.

---

## Step 3 — Security Audit (Optional / If Security Involved)

> [!IMPORTANT]
> The security audit is optional. Generating it unnecessarily can break the sequential flow of work. Only generate a `security_audit.md` if security is explicitly involved in the task or if the user explicitly requests it. You may also ask the user directly in chat if they want a security audit before generating one.

If performing a security audit, produce a `security_audit.md` covering:

- **Public assets & env vars** — any `SUPABASE_SERVICE_ROLE_KEY`, credentials, or PII exposed to the browser bundle or wrongly prefixed with `NEXT_PUBLIC_`?
- **Supabase RLS & Storage policies** — table by table and bucket by bucket: is RLS enabled on every `public` table, are `USING` / `WITH CHECK` policies tightly scoped (no unintended `true` / anon writes), and are Storage buckets restricted correctly?
- **Postgres RPCs / `SECURITY DEFINER`** — do `SECURITY DEFINER` functions pin `search_path` and verify caller identity/authorization via `auth.uid()`?
- **Middleware & server-side auth** — is `middleware.ts` active and refreshing sessions properly? Do Server Components, Server Actions, and Route Handlers validate identity with `supabase.auth.getUser()` rather than trusting unverified `getSession()`?
- **Route Handlers, Server Actions & Edge Functions** — rate limiting, input schema validation (e.g. Zod), CORS allowlists, and `verify_jwt` / auth checks
- **Authentication flows** — hardcoded values, weak hash algorithms, bypassable gates, and open-redirect checks on `next` / `redirectTo` callback parameters
- **Cookies** — `HttpOnly`, `Secure`, and `SameSite` flags via `@supabase/ssr`; no forgeable client-side auth cookies
- **HTTP security headers** — CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`
- **New tables/buckets missing RLS** — verify every newly proposed table or storage bucket includes RLS enablement and policies in its migration

Rate every finding: 🔴 Critical / 🟡 Medium / 🟢 Low / ✅ Clean

---

## Step 4 — Write the Implementation Plan

File: `docs/<category>/implementation_plan(<Feature Name>).md`

Sections:
1. **Background** — what is broken and why
2. **Core Model** — the intended flow as an ASCII diagram
3. **What Is Being Removed** — table of deletions
4. **Proposed Changes** — one section per file, with exact logic described
5. **New Database Schema, Migrations, RLS Policies & Storage Buckets** — if any
6. **File Change Summary** — full table: `File | Action | What changes`
7. **Verification Checklist** — numbered end-to-end scenarios

**Rules for the plan:**
- Ask clarifying questions in chat, never inside the plan document
- Do not use sections like "Open Questions" or "User Review Required" inside plan files
- If a `DESIGNS/` folder (or design mockups) exists in the repo, reference the relevant images before UI sections
- Set `RequestFeedback: true` on the artifact so the user must approve before execution

---

## Step 5 — Security / OTP / Email Explanations

If the plan involves security patterns the user may not know, include a companion
`security_audit.md` or inline explanation covering:

- **Email enumeration** — always return uniform responses for auth endpoints (sign-in, sign-up, password reset, OTP requests)
- **OTP / verification codes** — hash custom OTPs with expiry before storing (never plaintext); deliver via Supabase Auth or a server-side email provider (e.g. Resend/SMTP) from Route Handlers, Server Actions, or Edge Functions
- **Rate limiting & entry constraints** — enforce rate limiting server-side (DB-backed counter, Upstash Redis, or edge/platform limits) and lock out after N failed attempts. Enforce strict character length limits directly in the UI (e.g. `maxLength={4}` or `maxLength={6}` for PINs, `maxLength={6}` for OTPs) and validate identically on the server
- **Re-authentication vs. fresh sign-in** — require `reauthenticate()` or current credential verification before sensitive actions (email/password changes, account deletion)
- **Email verification & auth callbacks** — verify whether "Confirm email" is enabled in Supabase Auth settings, ensure PKCE callback route handling (e.g. `/auth/callback`) validates redirect targets, and keep production Site URL / Redirect URLs configured

---

## Step 6 — Create Milestones

File: `docs/<category>/milestones(<Feature Name>).md`

Each milestone must have:
- **Name** — descriptive (e.g. "Database Schema, RLS & Auth Guard")
- **Recommended Model** — which Antigravity model tier is best suited and why
- **Files table** — `File | Action (CREATE / MODIFY / DELETE)`
- **Key implementation details** — if the milestone has non-obvious logic
- **Gate ✅** — a checklist of manually verifiable outcomes

### Integration Testing & User Setup Guide
- **Integration Test Milestone:** Before the final UI/UX polish milestone, always insert an integration testing and connectivity milestone. Verify all Next.js Route Handlers, Server Actions, `middleware.ts`, Supabase Edge Functions, database migrations, and RLS/Storage policies work together end-to-end.
- **External Tasks Guide:** After the last milestone, append a step-by-step guide listing all external configuration tasks the user must fulfill (Supabase dashboard settings, Auth URL allowlists, custom SMTP setup, Edge Function secrets, hosting env vars, etc.).

### Model Assignment Heuristics

When creating milestones, select a concrete model recommendation from the active Antigravity **Gemini Helium** and **Gemini Hydrogen** tiers based on task complexity, reasoning depth, and speed.

See [references/models.md](./references/models.md) for full specifications, benchmarks, pricing, and tier-by-tier guidance.

| Type of Work | Recommended Model | Primary Strengths |
|---|---|---|
| **Deep Architectural Planning, Security Audits & Heavy Logic**<br>Comprehensive security audits, threat modeling, initial plan generation, complex Server Actions, Route Handlers, Supabase Edge Functions, Postgres transactions/RPCs, RLS/Storage policies, repository-wide bug fixing | **Gemini Helium (Extra High)** | Maximum reasoning depth (`xhigh`), highest benchmark accuracy (AA Intelligence Index v5.1: 55, SWE-sweep: 18.9%, TrustyWebBench v1.8: 7.5%), up to 2× faster coding turns than Hydrogen with 40% fewer reverts |
| **Complex Full-Stack Feature Execution & Integration**<br>Interactive multi-file feature flows, component-to-API/Supabase integration, asynchronous data orchestration, reactive state machines, integration testing milestones | **Gemini Helium (High)** *(default)* | Best balance of intelligence, speed, and token economy; matches Hydrogen's top intelligence using 40%+ fewer output tokens |
| **Standard Feature Implementation & API Routes**<br>New Next.js pages, standard Route Handlers/Server Actions, design-system aligned UI, client-side validation, structured refactors | **Gemini Helium (Medium)** | Fast, cost-efficient multi-step delivery with solid contextual accuracy and disciplined edits |
| **Lightweight UI, Utilities & Quick Fixes**<br>Form controls, OTP input boxes, countdown timers, regex validation, isolated bug fixes, styling touch-ups | **Gemini Helium (Low)** | Lowest latency and minimal token overhead for focused single-file edits and quick iterations |
| **Deep Alternative Baseline & Second-Opinion Debugging**<br>Stubborn repository-wide bugs, independent architectural cross-checks, or comparative verification passes | **Gemini Hydrogen (Extra High)** | Dedicated baseline `xhigh` reasoning (SWE-sweep: ~13.5%, AA Intelligence Index v5.1: 50) for second-pass analysis and complex edge-case checks |
| **Secondary Full-Stack & Agentic Workflows**<br>Everyday coding milestones, backend service scaffolding, and parallel fallback when diversifying off Helium | **Gemini Hydrogen (High)** *(default)* | Proven general-purpose coding and agentic reasoning tier with strong multi-step stability |
| **Routine Implementation & Maintenance**<br>Boilerplate endpoints, test scaffolding, documentation updates, and moderate UI adjustments | **Gemini Hydrogen (Medium)** | Balanced speed and reasoning depth for straightforward, low-risk tasks |
| **Simple Edits & Trivial Lookups**<br>Minor CSS/copy tweaks, formatting fixes, quick syntax corrections | **Gemini Hydrogen (Low)** | Fast turnaround for lightweight tasks without extra reasoning overhead |

**Summary table at the end:**
`| # | Milestone | Status | Model | New Files | Modified Files |`

Mark completed milestones as `✅ Done`, current as `⏳ Next`, future as `—`.

---

## Step 7 — Persist Rules Learned

After the plan is approved, add any new behavioral rules to the repository's root
`AGENTS.md` (workspace, shared via Git) or `~/.gemini/config/AGENTS.md` (global, machine-local).

- **Milestone Gates** — do not chain milestones without user permission. Once "proceed" is received, first verify previous milestone completion through a codebase run (e.g. build/typecheck/lint/tests), mark it as achieved in the milestones file (keeping all milestone data intact), and then begin the next milestone. Do NOT run browser-based automated tests (even in turbo mode) unless the user explicitly instructs you to do so.
- **Security reference** — follow the repository's documented security standards (e.g. `AGENTS.md`, `docs/security/`, or Supabase RLS conventions) and always keep service-role keys server-only.
- **UI approval gate** — if design assets exist or the user asks for mockups, generate/reference a design image before writing UI code.

---

## Step 8 — Save All Artifacts to Docs

Copy all generated artifacts to the project `docs/` folder under the appropriate category:

```text
docs/
  <Category>/
    implementation_plan(<Feature Name>).md
    milestones(<Feature Name>).md
    security_audit.md   # only if generated
```

Use the appropriate command for your shell:
- **Linux / macOS / Cloud containers (bash/sh):** `mkdir -p "docs/<Category>" && cp "<src>" "docs/<Category>/"`
- **Windows (PowerShell):** `New-Item -ItemType Directory -Force "docs\<Category>"; Copy-Item "<src>" "docs\<Category>\"`

---

## Output Checklist

Before handing off to the user for approval, confirm:

- [ ] `security_audit.md` produced with severity ratings (only if security is involved or requested)
- [ ] `implementation_plan(<Name>).md` covers all removals, fixes, and new features
- [ ] `milestones(<Name>).md` has Gemini Helium/Hydrogen model assignments + gates for every milestone
- [ ] All rules learned are written to `AGENTS.md`
- [ ] All generated docs saved to `docs/<Category>/`
- [ ] Implementation plan artifact has `RequestFeedback: true`
- [ ] Milestones marked with current status (`✅` / `⏳` / `—`)
