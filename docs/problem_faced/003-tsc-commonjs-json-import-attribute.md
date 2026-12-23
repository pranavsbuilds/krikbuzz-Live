# 003 — TypeScript Build Failure on JSON Import Attribute

**Status:** Solved (commit `6d8063a`)  
**Area:** Build / TypeScript (`tsconfig.server.json`)  

## Problem Faced

During the BS-M8 final system test gate, `npm test`, `npm run typecheck`, `npm run lint`, and `next build` all passed, but `tsc -p tsconfig.server.json` failed with:

```text
src/server/modules/simulator/teams.ts(1,42): error TS2856:
Import attributes are not allowed on statements that compile to CommonJS 'require' calls.
```

## Root Cause

`package.json` omits `"type": "module"`, so `tsc -p tsconfig.server.json` with `"module": "NodeNext"` compiles server `.ts` files to CommonJS (`require()`). Vitest and `tsc --noEmit` allowed `import rawTeams from "./data/teams.json" with { type: "json" }`, but emitting CommonJS rejected the `with { type: "json" }` attribute.

## Solution

Removed the `with { type: "json" }` attribute in `src/server/modules/simulator/teams.ts`:

```ts
import rawTeams from "./data/teams.json";
```

Re-running `npm run build` succeeded cleanly and emitted `dist/server/modules/simulator/data/teams.json`.

## Trade-Offs

- **Accepted:** Relies on `resolveJsonModule: true` in `tsconfig.server.json` and CommonJS emission on the server.
- **Benefit:** Works identically across `vitest`, `tsx`, `tsc --noEmit`, and production `node dist/server/server.js` with zero extra build scripts. If the repo ever migrates to `"type": "module"`, the import attribute will need to be restored.

## References

- `src/server/modules/simulator/teams.ts`
- `tsconfig.server.json`
- Commit: `6d8063a`
