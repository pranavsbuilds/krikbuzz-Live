# Antigravity Model Capabilities Guide

Reference specifications and milestone assignment guidance for the active **Gemini Helium** and **Gemini Hydrogen** models in Antigravity (Next.js + Supabase workflows).

---

## Core Specifications Overview

| Specification | Gemini Helium (`gemini-helium`) | Gemini Hydrogen (`gemini-4-hydrogen`) |
|---|---|---|
| **Role / Generation** | Optimized successor/evolution of Hydrogen for agentic coding & parallel subagents (Dec 2026) | Baseline workhorse model for everyday coding & agentic workflows (Nov 2026) |
| **Context Window** | 1M tokens (`1,048,576`) unified multimodal (text, images, audio, video) | 1M tokens (`1,048,576`) shared multimodal (text, images, audio, video) |
| **Output Token Limit** | Up to 64K / 128K default synchronous (extensible to 1M via background long decode) | Standard synchronous limits |
| **Thinking Levels** | `Low`, `Medium`, `High` (default), `Extra High` (`xhigh`) *(also supports `minimal` in API)* | `Low`, `Medium`, `High` (default), `Extra High` (`xhigh`) |
| **Token Efficiency & Speed** | 40%+ fewer output tokens for equivalent intelligence; up to 2× faster coding turns at `xhigh`; 40% fewer reverts | Standard baseline throughput and token usage |
| **Benchmarks** | AA Intelligence Index v5.1: **55** (`xhigh`) · SWE-sweep: **18.9%** (`xhigh`) · Zapier AutomationBench v1.5: **52.0%** · TrustyWebBench v1.8: **7.5%** | AA Intelligence Index v5.1: **50** (`xhigh`) · SWE-sweep: **~13.5%** (`xhigh`) · TrustyWebBench v1.8: **1.5%** |
| **API / Vertex PayGo Reference** | \$1.50 / 1M input tokens · \$7.50 / 1M output tokens *(50% less for Batch/Deferred)* | \$1.50 / 1M input tokens · \$7.50 / 1M output tokens *(50% less for Batch/Deferred)* |

---

## 1. Gemini Helium Series (Primary Default — Speed, Efficiency & Top Reasoning)

- **Gemini Helium (Extra High)**:
  - *Profile*: Maximum reasoning depth (`xhigh`) on Google's most efficient Antigravity model.
  - *Capabilities*: Highest score on SWE-sweep (18.9%), Artificial Analysis Intelligence Index v5.1 (55), and secure-from-the-start code generation (TrustyWebBench v1.8: 7.5%), while running up to 2× faster than Hydrogen at `xhigh` with 40% fewer reverts.
  - *When to assign*: Initial architectural planning (Steps 1–4), security audits (`security_audit.md`), Supabase RLS & Storage policies, `SECURITY DEFINER` Postgres RPCs, complex Server Actions / Edge Functions with transactions or auth/OTP flows, and hard root-cause debugging.
- **Gemini Helium (High)** *(default)*:
  - *Profile*: Default balanced powerhouse combining high thinking depth with strong token efficiency (40%+ fewer output tokens than Hydrogen for matching intelligence).
  - *Capabilities*: Multi-file full-stack execution, complex Next.js App Router / React state orchestration, Supabase client/server wiring, auth callback & middleware flows, and integration testing milestones.
  - *When to assign*: Primary workhorse for most feature delivery and backend integration milestones.
- **Gemini Helium (Medium)**:
  - *Profile*: Fast, cost-effective intermediate reasoning tier.
  - *Capabilities*: Clean UI scaffolding, standard Next.js Route Handlers / Server Actions, Zod validation, and well-scoped multi-file edits.
  - *When to assign*: Standard feature pages, dashboard views, form flows, and routine refactoring milestones.
- **Gemini Helium (Low)**:
  - *Profile*: Low-latency, minimal-overhead tier for quick, bounded tasks.
  - *Capabilities*: Rapid single-file edits, isolated bug fixes, styling polish, regex tweaks, and simple UI utilities.
  - *When to assign*: Minor polish milestones, OTP input styling, countdown timers, and quick localized fixes.

---

## 2. Gemini Hydrogen Series (Baseline Workhorse & Second-Opinion Track)

- **Gemini Hydrogen (Extra High)**:
  - *Profile*: Deepest baseline reasoning tier (`xhigh`) on `gemini-4-hydrogen`.
  - *Capabilities*: Strong multi-step analysis (AA Intelligence Index v5.1: 50, SWE-sweep: ~13.5%), useful as an independent cross-check when comparing reasoning paths.
  - *When to assign*: Second-opinion debugging, alternative implementation verification, or baseline heavy logic passes.
- **Gemini Hydrogen (High)** *(default)*:
  - *Profile*: Standard default tier for everyday coding and agentic workflows on Hydrogen.
  - *Capabilities*: Reliable multi-file edits, Supabase service/migration scaffolding, and iterative feature development.
  - *When to assign*: General-purpose milestones or secondary fallback when Helium is not selected.
- **Gemini Hydrogen (Medium)**:
  - *Profile*: Balanced speed and reasoning for routine tasks.
  - *Capabilities*: Standard CRUD endpoints, test boilerplate, documentation updates, and moderate component changes.
  - *When to assign*: Low-risk implementation, cleanup, and maintenance milestones.
- **Gemini Hydrogen (Low)**:
  - *Profile*: Fast, lightweight baseline tier.
  - *Capabilities*: Straightforward edits, copy/CSS tweaks, and quick lookups with minimal token usage.
  - *When to assign*: Trivial follow-ups, formatting fixes, and minor single-line changes.
