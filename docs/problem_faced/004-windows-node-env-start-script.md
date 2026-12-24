# 004 — `npm run start` Fails on Windows PowerShell/CMD (`NODE_ENV` Not Recognized)

## 1. Problem Faced
Running `npm run start` on Windows PowerShell or CMD failed with:
```text
> krikbuzz-live@0.1.0 start
> NODE_ENV=production node dist/server/server.js

'NODE_ENV' is not recognized as an internal or external command,
operable program or batch file.
```

## 2. Root Cause
`package.json` defined `"start": "NODE_ENV=production node dist/server/server.js"` using POSIX inline environment variable syntax, which is not supported by Windows `cmd.exe` (npm's default script shell on Windows) or PowerShell.

## 3. Solution
Installed `cross-env` as a runtime dependency and updated `package.json`:
```json
"start": "cross-env NODE_ENV=production node dist/server/server.js"
```
`cross-env` sets `NODE_ENV=production` in a cross-platform way before spawning `node dist/server/server.js`.

## 4. Trade-Offs
- Adds a small runtime dependency (`cross-env`) instead of a custom wrapper script, keeping `package.json` declarative and familiar to Node.js developers across Windows, macOS, and Linux.
- Placed in `dependencies` (not `devDependencies`) so `npm install --omit=dev` in production containers still supports `npm run start`.

## 5. References
- [`package.json`](../../package.json)
