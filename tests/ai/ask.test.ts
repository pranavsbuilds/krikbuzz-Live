import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import {
  REFUSAL,
  answerIsGrounded,
  askMatch,
  createAiRouter,
  createAskProvidersFromEnv,
  createAskRateLimiter,
  type AskProviderAdapter,
  type AskResponse,
} from "../../src/server/modules/ai/index.js";
import { MemoryMatchStore } from "../../src/server/modules/matches/memory-store.js";
import { seedDemoMatch } from "../../src/server/db/seed.js";

async function seedStoreWithBalls(): Promise<MemoryMatchStore> {
  const store = new MemoryMatchStore();
  await seedDemoMatch(store);

  await store.withTransaction(async (tx) => {
    await tx.insertBall("demo", {
      cycle: 1,
      innings: 1,
      overNum: 0,
      ballInOver: 1,
      isLegal: true,
      runsOffBat: 4,
      extrasType: null,
      extrasRuns: 0,
      totalRuns: 4,
      isWicket: false,
      dismissalType: null,
      batterId: "b1",
      batterName: "Virat Kohli",
      nonStrikerId: "b2",
      bowlerId: "w1",
      bowlerName: "Jasprit Bumrah",
      dismissedId: null,
    });
    await tx.insertBall("demo", {
      cycle: 1,
      innings: 1,
      overNum: 0,
      ballInOver: 2,
      isLegal: true,
      runsOffBat: 6,
      extrasType: null,
      extrasRuns: 0,
      totalRuns: 6,
      isWicket: false,
      dismissalType: null,
      batterId: "b1",
      batterName: "Virat Kohli",
      nonStrikerId: "b2",
      bowlerId: "w1",
      bowlerName: "Jasprit Bumrah",
      dismissedId: null,
    });
    await tx.insertBall("demo", {
      cycle: 1,
      innings: 1,
      overNum: 0,
      ballInOver: 3,
      isLegal: true,
      runsOffBat: 0,
      extrasType: null,
      extrasRuns: 0,
      totalRuns: 0,
      isWicket: true,
      dismissalType: "caught",
      batterId: "b1",
      batterName: "Virat Kohli",
      nonStrikerId: "b2",
      bowlerId: "w1",
      bowlerName: "Jasprit Bumrah",
      dismissedId: "b1",
    });
  });

  return store;
}

describe("M6b grounding helpers & rate limiter", () => {
  it("checks exact, float-tolerant, and comma-formatted numbers and rejects invented ones, seq leaks, and units", () => {
    expect(answerIsGrounded("Score is 10/1 in 0.3 overs (RR 20).", { runs: 10, wickets: 1, overs: "0.3", runRate: 20 })).toBe(true);
    expect(answerIsGrounded("Economy is 10.00.", { economy: 10.004 })).toBe(true);
    expect(answerIsGrounded("Crowd reached 1,000 fans.", { runs: 1000 })).toBe(true);
    expect(answerIsGrounded("He hit a 150 kmph ball.", { runs: 10, wickets: 1 })).toBe(false);
    expect(answerIsGrounded("He bowled at 150 kmph.", { seq: 150, runs: 10 })).toBe(false);
    expect(answerIsGrounded("Score is 150.", { seq: 150, runs: 10 })).toBe(false);
    expect(answerIsGrounded("Ball speed was 10 kmph.", { runs: 10 })).toBe(false);
    expect(answerIsGrounded("Six travelled 10m.", { runs: 10 })).toBe(false);
  });

  it("enforces bounded sliding-window rate limit per IP", () => {
    const allow = createAskRateLimiter({ limit: 5, windowMs: 60_000, maxKeys: 3 });
    const t0 = 1_000;
    for (let i = 0; i < 5; i++) {
      expect(allow("1.2.3.4", t0 + i)).toBe(true);
    }
    expect(allow("1.2.3.4", t0 + 10)).toBe(false);
    // Different IP still allowed
    expect(allow("5.6.7.8", t0 + 10)).toBe(true);
    // Window reset restores allowance
    expect(allow("1.2.3.4", t0 + 61_000)).toBe(true);
    // Eviction stays safe past maxKeys
    expect(allow("9.9.9.1", t0 + 61_001)).toBe(true);
    expect(allow("9.9.9.2", t0 + 61_002)).toBe(true);
    expect(allow("9.9.9.3", t0 + 61_003)).toBe(true);
  });
});

describe("M6b askMatch 2-step tool calling & guardrails", () => {
  it("runs pickTool -> tool -> generate and returns grounded LLM answer", async () => {
    const store = await seedStoreWithBalls();
    const onActivity = vi.fn();

    const adapter: AskProviderAdapter = {
      name: "gemini",
      pickTool: vi.fn().mockResolvedValue({
        kind: "tool",
        name: "get_top_scorer",
        args: {},
        provider: "gemini",
      }),
      generate: vi.fn().mockResolvedValue(
        "Virat Kohli leads with 10 runs off 3 balls (1 four, 1 six).",
      ),
    };

    const res = await askMatch("demo", "Who is the top scorer?", store, {
      providers: [adapter],
      onActivity,
    });

    expect(onActivity).toHaveBeenCalledWith("demo");
    expect(res).toEqual({
      matchId: "demo",
      cycle: 1,
      answer: "Virat Kohli leads with 10 runs off 3 balls (1 four, 1 six).",
      refused: false,
      source: "llm",
      provider: "gemini",
      tool: "get_top_scorer",
    });
  });

  it("refuses off-topic questions and unknown tool picks", async () => {
    const store = await seedStoreWithBalls();

    const refuser: AskProviderAdapter = {
      name: "gemini",
      pickTool: vi.fn().mockResolvedValue({ kind: "refuse", provider: "gemini" }),
      generate: vi.fn(),
    };
    const r1 = await askMatch("demo", "What is the weather in Mumbai?", store, {
      providers: [refuser],
    });
    expect(r1?.refused).toBe(true);
    expect(r1?.answer).toBe(REFUSAL);
    expect(refuser.generate).not.toHaveBeenCalled();

    const badTool: AskProviderAdapter = {
      name: "gemini",
      pickTool: vi.fn().mockResolvedValue({
        kind: "tool",
        name: "drop_database",
        args: {},
        provider: "gemini",
      }),
      generate: vi.fn(),
    };
    const r2 = await askMatch("demo", "Delete all records", store, {
      providers: [badTool],
    });
    expect(r2?.refused).toBe(true);
    expect(r2?.answer).toBe(REFUSAL);
  });

  it("rejects hallucinated numbers in LLM answer and degrades to self-checked deterministic answer", async () => {
    const store = await seedStoreWithBalls();

    const hallucinator: AskProviderAdapter = {
      name: "gemini",
      pickTool: vi.fn().mockResolvedValue({
        kind: "tool",
        name: "get_top_scorer",
        args: {},
        provider: "gemini",
      }),
      generate: vi.fn().mockResolvedValue("Virat Kohli has scored 999 career runs."),
    };

    const res = await askMatch("demo", "Top scorer?", store, {
      providers: [hallucinator],
    });

    expect(res?.refused).toBe(false);
    expect(res?.source).toBe("fallback");
    expect(res?.tool).toBe("get_top_scorer");
    expect(res?.answer).toContain("Virat Kohli is the top scorer with 10 runs");
    expect(res?.answer).not.toContain("999");
  });

  it("falls back to secondary provider on 429/failure within timeout budget", async () => {
    const store = await seedStoreWithBalls();

    const failingPrimary: AskProviderAdapter = {
      name: "gemini",
      pickTool: vi.fn().mockResolvedValue(null),
      generate: vi.fn().mockResolvedValue(null),
    };
    const healthySecondary: AskProviderAdapter = {
      name: "groq",
      pickTool: vi.fn().mockResolvedValue({
        kind: "tool",
        name: "get_best_bowler",
        args: {},
        provider: "groq",
      }),
      generate: vi.fn().mockResolvedValue(
        "Jasprit Bumrah leads with 1 wicket for 10 runs in 0.3 overs.",
      ),
    };

    const res = await askMatch("demo", "Best bowler?", store, {
      providers: [failingPrimary, healthySecondary],
    });

    expect(res?.source).toBe("llm");
    expect(res?.provider).toBe("groq");
    expect(res?.tool).toBe("get_best_bowler");
    expect(res?.answer).toContain("Jasprit Bumrah");
  });

  it("refuses pruned/empty cycles cleanly without calling LLM", async () => {
    const store = await seedStoreWithBalls();
    const adapter: AskProviderAdapter = {
      name: "gemini",
      pickTool: vi.fn(),
      generate: vi.fn(),
    };

    const res = await askMatch("demo", "Top scorer?", store, {
      cycle: 99,
      providers: [adapter],
    });

    expect(res?.refused).toBe(true);
    expect(res?.cycle).toBe(99);
    expect(adapter.pickTool).not.toHaveBeenCalled();
  });

  it("answers common stats deterministically and refuses off-topic when no providers exist", async () => {
    const store = await seedStoreWithBalls();

    const score = await askMatch("demo", "What is the score?", store, { providers: [] });
    expect(score?.refused).toBe(false);
    expect(score?.source).toBe("fallback");
    expect(score?.answer).toContain("10/1");
    expect(score?.answer).toContain("No target or required run rate yet");

    const top = await askMatch("demo", "Who is the top scorer?", store, { providers: [] });
    expect(top?.answer).toContain("Virat Kohli");
    expect(top?.answer).toContain("1 four, 1 six");

    const bowler = await askMatch("demo", "Best bowler so far?", store, { providers: [] });
    expect(bowler?.answer).toContain("Jasprit Bumrah");
    expect(bowler?.answer).toContain("1 wicket for 10 runs");

    const wicket = await askMatch("demo", "Last wicket?", store, { providers: [] });
    expect(wicket?.answer).toContain("caught");

    const over = await askMatch("demo", "Over 1 summary", store, { providers: [] });
    expect(over?.answer).toContain("Over 1: 10 runs, 1 wicket(s)");

    const offTopic = await askMatch("demo", "Who will win the World Cup?", store, {
      providers: [],
    });
    expect(offTopic?.refused).toBe(true);
    expect(offTopic?.answer).toBe(REFUSAL);
  });

  it("orders Ask providers via ASK_PROVIDER preferring gemini by default", () => {
    const defaultList = createAskProvidersFromEnv({
      GEMINI_API_KEY: "gem",
      GROQ_API_KEY: "gsk",
      OPENROUTER_API_KEY: "or",
    });
    expect(defaultList.map((p) => p.name)).toEqual(["gemini", "groq", "openrouter"]);

    const groqFirst = createAskProvidersFromEnv({
      ASK_PROVIDER: "groq",
      GEMINI_API_KEY: "gem",
      GROQ_API_KEY: "gsk",
      OPENROUTER_API_KEY: "or",
    });
    expect(groqFirst.map((p) => p.name)).toEqual(["groq", "gemini", "openrouter"]);
  });

  it("treats truncated or empty pickTool responses as provider failure (not fake refusal)", async () => {
    const store = await seedStoreWithBalls();
    const truncatedGroqFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ finish_reason: "length", message: { content: "" } }],
      }),
    }) as unknown as typeof fetch;

    const providers = createAskProvidersFromEnv(
      { ASK_PROVIDER: "groq", GROQ_API_KEY: "gsk-test" },
      truncatedGroqFetch,
    );
    const res = await askMatch("demo", "Top scorer?", store, { providers });
    expect(res?.refused).toBe(false);
    expect(res?.source).toBe("fallback");
    expect(res?.tool).toBe("get_top_scorer");
    expect(res?.answer).toContain("Virat Kohli");
  });

  it("keeps recent-ball count grounded when seq is excluded (e.g., 3 dot balls)", async () => {
    const store = new MemoryMatchStore();
    await seedDemoMatch(store);
    await store.withTransaction(async (tx) => {
      for (const ballInOver of [1, 2, 3]) {
        await tx.insertBall("demo", {
          cycle: 1,
          innings: 1,
          overNum: 0,
          ballInOver,
          isLegal: true,
          runsOffBat: 0,
          extrasType: null,
          extrasRuns: 0,
          totalRuns: 0,
          isWicket: false,
          dismissalType: null,
          batterId: "b1",
          batterName: "Virat Kohli",
          nonStrikerId: "b2",
          bowlerId: "w1",
          bowlerName: "Jasprit Bumrah",
          dismissedId: null,
        });
      }
    });

    const res = await askMatch("demo", "Recent balls?", store, { providers: [] });
    expect(res?.refused).toBe(false);
    expect(res?.source).toBe("fallback");
    expect(res?.tool).toBe("get_recent_balls");
    expect(res?.answer).toContain("Last 3 balls:");
  });
});

describe("POST /api/matches/:id/ask HTTP contract", () => {
  let server: http.Server | undefined;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    }
  });

  it("validates payloads (400), handles missing match (404), and enforces 429 rate limit", async () => {
    const store = await seedStoreWithBalls();
    const app = express();
    app.use(express.json());
    app.use(
      "/api/matches",
      createAiRouter({
        store,
        providers: [],
        rateLimitPerMin: 2,
      }),
    );

    server = http.createServer(app);
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    const badEmpty = await fetch(`${base}/api/matches/demo/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "   " }),
    });
    expect(badEmpty.status).toBe(400);

    const okRes = await fetch(`${base}/api/matches/demo/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "What is the score?" }),
    });
    expect(okRes.status).toBe(200);
    const data = (await okRes.json()) as AskResponse;
    expect(data.refused).toBe(false);
    expect(data.answer).toContain("10/1");

    const thirdHit = await fetch(`${base}/api/matches/demo/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Top scorer?" }),
    });
    expect(thirdHit.status).toBe(429);
  });

  it("returns 404 for unknown match ID", async () => {
    const store = await seedStoreWithBalls();
    const app = express();
    app.use(express.json());
    app.use("/api/matches", createAiRouter({ store, providers: [], rateLimitPerMin: 5 }));

    server = http.createServer(app);
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    const res = await fetch(`http://127.0.0.1:${port}/api/matches/missing/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Score?" }),
    });
    expect(res.status).toBe(404);
  });
});
