# 007 — Render Production OOM: `next.config.ts` Triggered Runtime `yarn add typescript`

**Status:** Solved  
**Area:** Deployment (`Dockerfile` / Next.js 15 / Render Free 512 MB)  

## Problem Faced

The initial Render deploy (`dep-dcn515sipgvc73bbktpg`) built the Docker image cleanly and connected to Supabase, then crashed at startup with `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`, exited with status `1`, and timed out Render's port scan:

```text
⚠ Installing TypeScript as it was not found while loading "next.config.ts".
Installing devDependencies (yarn):
- typescript@5.8.2
yarn add v1.22.22
FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
```

## Root Cause

- The multi-stage `Dockerfile` ran `npm prune --omit=dev` in Stage 1 (removing `typescript`, which lives in `devDependencies`) and copied `next.config.ts` into the minimal Stage 2 runtime image.
- At runtime, `nextApp.prepare()` attempted to load `next.config.ts`, detected `typescript` was missing, and spawned `yarn add --exact --dev typescript@5.8.2` inside the 512 MB Render Free container (Node default heap ~256 MB), causing an immediate OOM crash before the HTTP server bound `$PORT`.

## Solution

- Converted `next.config.ts` to `next.config.mjs` (preserving editor type hints with JSDoc `@type {import("next").NextConfig}`) so Next.js loads its config natively with zero runtime TypeScript dependency.
- Updated `Dockerfile` to copy `next.config.mjs` in both stages.

## Trade-Offs

- **Accepted:** Uses plain ESM JS (`next.config.mjs`) with JSDoc typing instead of `next.config.ts` so the production image stays slim (`npm prune --omit=dev`) and boots rapidly without shipping `typescript` or `devDependencies`.

## References

- `next.config.mjs` (replaced `next.config.ts`)
- `Dockerfile`
- Render deploy `dep-dcn515sipgvc73bbktpg` on service `srv-dcn515cipgvc73bbkr6g`
