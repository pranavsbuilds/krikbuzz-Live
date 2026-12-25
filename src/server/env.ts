import dotenv from "dotenv";

// Load .env first, then allow gitignored .env.local to override (including stale shell exports)
dotenv.config();
dotenv.config({ path: ".env.local", override: true });
