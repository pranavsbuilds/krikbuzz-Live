# 005 — Custom Server Ignores `.env` (`DATABASE_URL is required in production`)

## 1. Problem Faced
Even with `DATABASE_URL` configured in `.env`, running `npm run start` (or `npm run dev`) failed to see `.env` variables:
```text
Failed to start server: Error: DATABASE_URL is required in production
    at initStore (dist/server/server.js:31:15)
```

## 2. Root Cause
Next.js's own CLI (`next dev` / `next start`) automatically loads `.env`, but Krikbuzz Live uses a custom Express + Next.js server entrypoint (`src/server/server.ts` compiled to `dist/server/server.js`) launched directly via `node` or `tsx` without `--env-file` or `dotenv`.

## 3. Solution
Installed `dotenv` and added `import "dotenv/config";` as the first line of `src/server/server.ts`.
- Works in both `npm run dev` (`tsx watch`) and `npm run start` (`node dist/server/server.js`).
- Silently no-ops when `.env` is absent (e.g., in cloud hosting where environment variables are injected directly), and never overrides already-set shell environment variables.

## 4. Trade-Offs
- Adds a tiny, zero-config runtime dependency (`dotenv`) instead of relying on Node-version-specific `--env-file-if-exists=.env` flags.

## 5. References
- [`src/server/server.ts`](../../src/server/server.ts)
- [`package.json`](../../package.json)
