import { describe, expect, it, vi } from "vitest";
import {
  buildFallbackCommentary,
  cleanLine,
  createCommentaryGenerator,
  lineIsGrounded,
  outcomeKey,
  parseAiOutcomes,
  type BallCommentaryInput,
} from "../../src/server/modules/ai/index.js";

const sampleBall: BallCommentaryInput = {
  matchId: "demo",
  cycle: 1,
  seq: 1,
  innings: 1,
  overLabel: "1.2",
  batterName: "Virat Kohli",
  bowlerName: "Jasprit Bumrah",
  runsOffBat: 4,
  extrasType: null,
  extrasRuns: 0,
  totalRuns: 4,
  isWicket: false,
  dismissalType: null,
  scoreRuns: 18,
  scoreWickets: 0,
};

describe("BS-M5: grounded fallback templates", () => {
  it("renders crisp 1-line commentary for outcomes, extras, and every dismissal type", () => {
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 0, totalRuns: 0 })).toMatch(
      /Dot ball|no run/i,
    );
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 1, totalRuns: 1 })).toMatch(
      /single/i,
    );
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 2, totalRuns: 2 })).toMatch(
      /two runs/i,
    );
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 3, totalRuns: 3 })).toMatch(
      /three/i,
    );
    expect(buildFallbackCommentary(sampleBall)).toContain("FOUR!");
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 6, totalRuns: 6 })).toContain(
      "SIX!",
    );
    const wide1 = buildFallbackCommentary({
      ...sampleBall,
      runsOffBat: 0,
      extrasType: "wide",
      extrasRuns: 1,
      totalRuns: 1,
    });
    expect(wide1).toContain("Wide ball");
    expect(wide1).toContain("1 extra run ");

    const wide2 = buildFallbackCommentary({
      ...sampleBall,
      runsOffBat: 0,
      extrasType: "wide",
      extrasRuns: 2,
      totalRuns: 2,
    });
    expect(wide2).toContain("2 extra runs ");

    const noBall1 = buildFallbackCommentary({
      ...sampleBall,
      runsOffBat: 0,
      extrasType: "no_ball",
      extrasRuns: 1,
      totalRuns: 1,
    });
    expect(noBall1).toContain("No ball");
    expect(noBall1).toContain("1 run added");

    const noBall2 = buildFallbackCommentary({
      ...sampleBall,
      runsOffBat: 1,
      extrasType: "no_ball",
      extrasRuns: 1,
      totalRuns: 2,
    });
    expect(noBall2).toContain("No ball");
    expect(noBall2).toContain("2 runs added");

    for (const d of ["bowled", "caught", "lbw", "run_out"] as const) {
      const line = buildFallbackCommentary({
        ...sampleBall,
        runsOffBat: 0,
        totalRuns: 0,
        isWicket: true,
        dismissalType: d,
      });
      expect(line).toContain("WICKET!");
      expect(line).toContain("Virat Kohli");
      expect(line).toContain("Jasprit Bumrah");
      expect(line).toContain("(18/0)");
    }
  });

  it("omits redundant over prefixes and routine score tags while keeping wicket scores and neutral run-out phrasing", () => {
    for (const runs of [0, 1, 2, 3, 4, 6]) {
      const line = buildFallbackCommentary({
        ...sampleBall,
        runsOffBat: runs,
        totalRuns: runs,
      });
      expect(line.startsWith(sampleBall.overLabel)).toBe(false);
      expect(line.endsWith(`(${sampleBall.scoreRuns}/${sampleBall.scoreWickets}).`)).toBe(false);
    }

    const runOut = buildFallbackCommentary({
      ...sampleBall,
      runsOffBat: 0,
      totalRuns: 0,
      isWicket: true,
      dismissalType: "run_out",
    });
    expect(runOut.startsWith(sampleBall.overLabel)).toBe(false);
    expect(runOut).not.toMatch(/strikes/i);
    expect(runOut).toContain("(18/0)");
  });

  it("rotates variants deterministically by seq and reacts to streaks", () => {
    const v0 = buildFallbackCommentary({ ...sampleBall, seq: 0, runsOffBat: 0, totalRuns: 0 });
    const v1 = buildFallbackCommentary({ ...sampleBall, seq: 1, runsOffBat: 0, totalRuns: 0 });
    expect(v0).not.toBe(v1);

    const dot1: BallCommentaryInput = { ...sampleBall, seq: 1, runsOffBat: 0, totalRuns: 0 };
    const dot2: BallCommentaryInput = { ...sampleBall, seq: 2, runsOffBat: 0, totalRuns: 0 };
    const dot3: BallCommentaryInput = { ...sampleBall, seq: 3, runsOffBat: 0, totalRuns: 0 };
    const dot4: BallCommentaryInput = { ...sampleBall, seq: 4, runsOffBat: 0, totalRuns: 0 };
    const dot5: BallCommentaryInput = { ...sampleBall, seq: 5, runsOffBat: 0, totalRuns: 0 };

    expect(buildFallbackCommentary(dot2, [dot1])).toContain("Two dots in a row");
    expect(buildFallbackCommentary(dot3, [dot1, dot2])).toContain("Three dots in a row");
    expect(buildFallbackCommentary(dot4, [dot1, dot2, dot3])).toContain("Pressure building");
    expect(buildFallbackCommentary(dot5, [dot1, dot2, dot3, dot4])).toContain("Pressure building");

    const four1: BallCommentaryInput = { ...sampleBall, seq: 6, runsOffBat: 4, totalRuns: 4 };
    const four2: BallCommentaryInput = { ...sampleBall, seq: 7, runsOffBat: 4, totalRuns: 4 };
    expect(buildFallbackCommentary(four2, [four1])).toContain("Back-to-back FOURs!");

    const sixAfterFour: BallCommentaryInput = { ...sampleBall, seq: 8, runsOffBat: 6, totalRuns: 6 };
    expect(buildFallbackCommentary(sixAfterFour, [four1, four2])).toContain(
      "Back-to-back boundaries!",
    );

    const fourAfterDot: BallCommentaryInput = { ...sampleBall, seq: 9, runsOffBat: 4, totalRuns: 4 };
    expect(buildFallbackCommentary(fourAfterDot, [dot1])).toContain("After a dot, FOUR!");

    const wicketAfterSix: BallCommentaryInput = {
      ...sampleBall,
      seq: 10,
      runsOffBat: 0,
      totalRuns: 0,
      isWicket: true,
      dismissalType: "caught",
    };
    expect(buildFallbackCommentary(wicketAfterSix, [sixAfterFour])).toContain(
      "right after the boundary",
    );
  });
});

describe("M6 commentary helpers: outcomeKey, parseAiOutcomes, cleanLine, lineIsGrounded", () => {
  it("maps outcome keys and normalizes noball alias", () => {
    expect(outcomeKey({ extrasType: "wide", isWicket: false, runsOffBat: 0 })).toBe("wide");
    expect(outcomeKey({ extrasType: "no_ball", isWicket: false, runsOffBat: 1 })).toBe("no_ball");
    expect(outcomeKey({ extrasType: null, isWicket: true, runsOffBat: 0 })).toBe("wicket");
    expect(outcomeKey({ extrasType: null, isWicket: false, runsOffBat: 0 })).toBe("dot");
    expect(outcomeKey({ extrasType: null, isWicket: false, runsOffBat: 5 })).toBe("other");

    const parsed = parseAiOutcomes("wicket, noball");
    expect(parsed).not.toBe("all");
    expect((parsed as Set<string>).has("wicket")).toBe(true);
    expect((parsed as Set<string>).has("no_ball")).toBe(true);
    expect(parseAiOutcomes("all")).toBe("all");
  });

  it("sanitizes LLM lines and rejects unsafe/long/refusal outputs", () => {
    expect(cleanLine('  "Crisp drive!"\nExtra line  ')).toBe("Crisp drive!");
    expect(cleanLine("   ")).toBeNull();
    expect(cleanLine("unanswerable")).toBeNull();
    expect(cleanLine("a".repeat(201))).toBeNull();
    expect(cleanLine(Array.from({ length: 31 }, () => "word").join(" "))).toBeNull();
    expect(cleanLine("Huge SIX! 🔥")).toBeNull();
  });

  it("allows numbers from ball (incl. score) and previousBalls, blocks invented numbers, seq leaks, units, and milestones", () => {
    expect(lineIsGrounded("FOUR! Kohli moves the score to 18/0.", sampleBall)).toBe(true);
    expect(lineIsGrounded("That was 150 kmph off Bumrah!", sampleBall)).toBe(false);

    // Internal seq IDs must never authorize hallucinated stats
    const highSeqBall: BallCommentaryInput = { ...sampleBall, seq: 150 };
    expect(lineIsGrounded("Kohli blasts 150 runs!", highSeqBall)).toBe(false);
    expect(lineIsGrounded("A 150 kmph thunderbolt!", highSeqBall)).toBe(false);

    // Speed/distance units are blocked even if the number matches scoreRuns
    expect(lineIsGrounded("A huge 18m six!", sampleBall)).toBe(false);
    expect(lineIsGrounded("An 18 kmph slower ball!", sampleBall)).toBe(false);

    // Unsupported milestone claims without digits are blocked
    expect(lineIsGrounded("Kishan departs at fifty!", sampleBall)).toBe(false);
    expect(lineIsGrounded("Brings up his century in style.", sampleBall)).toBe(false);
    expect(lineIsGrounded("That is a maiden over.", sampleBall)).toBe(false);
    expect(lineIsGrounded("He completes a hat-trick!", sampleBall)).toBe(false);

    const prev: BallCommentaryInput = { ...sampleBall, seq: 0, runsOffBat: 5, totalRuns: 5 };
    expect(lineIsGrounded("After the 5 last ball, FOUR!", sampleBall, [prev])).toBe(true);
    expect(lineIsGrounded("After the 5 last ball, FOUR!", sampleBall, [])).toBe(false);

    // Formatted thousands-separated numbers are checked as complete values
    expect(lineIsGrounded("Kohli brings up 1,000 runs!", sampleBall)).toBe(false);
    expect(
      lineIsGrounded("Kohli brings up 1,000 runs!", { ...sampleBall, scoreRuns: 1000 }),
    ).toBe(true);
  });
});

describe("BS-M5 / M6: createCommentaryGenerator", () => {
  it("returns fallback immediately when no API keys are configured", async () => {
    const gen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "",
      openrouterApiKey: "",
      aiOutcomes: "all",
    });
    const res = await gen(sampleBall);
    expect(res.source).toBe("fallback");
    expect(res.commentary).toContain("FOUR!");
  });

  it("routes only wicket/no_ball to AI by default and skips LLM for common balls", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "WICKET! Caught off Bumrah (18/1)." }] } }],
      }),
    }) as unknown as typeof fetch;

    const gen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
      fetchFn: mockFetch,
    });

    const dotRes = await gen({ ...sampleBall, seq: 1, runsOffBat: 0, totalRuns: 0 });
    expect(dotRes.source).toBe("fallback");
    expect(mockFetch).not.toHaveBeenCalled();

    const fourRes = await gen({ ...sampleBall, seq: 2, runsOffBat: 4, totalRuns: 4 });
    expect(fourRes.source).toBe("fallback");
    expect(mockFetch).not.toHaveBeenCalled();

    const wicketRes = await gen({
      ...sampleBall,
      seq: 3,
      runsOffBat: 0,
      totalRuns: 0,
      isWicket: true,
      dismissalType: "caught",
      scoreWickets: 1,
    });
    expect(wicketRes.source).toBe("llm");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("rejects AI output with invented numbers and falls back to template", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          { content: { parts: [{ text: "WICKET! A 150 kmph thunderbolt!" }] } },
        ],
      }),
    }) as unknown as typeof fetch;

    const gen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
      fetchFn: mockFetch,
    });

    const res = await gen({
      ...sampleBall,
      runsOffBat: 0,
      totalRuns: 0,
      isWicket: true,
      dismissalType: "bowled",
    });
    expect(res.source).toBe("fallback");
    expect(res.commentary).not.toContain("150");
    expect(res.commentary).toContain("WICKET!");
  });

  it("isolates context buffer per (matchId, cycle, innings)", async () => {
    const gen = createCommentaryGenerator({ provider: "gemini", geminiApiKey: "" });

    // Four at end of innings 1
    await gen({ ...sampleBall, matchId: "m1", cycle: 1, innings: 1, seq: 1, runsOffBat: 4 });

    // Four on ball 1 of innings 2 must NOT trigger back-to-back fours
    const inn2 = await gen({
      ...sampleBall,
      matchId: "m1",
      cycle: 1,
      innings: 2,
      seq: 2,
      runsOffBat: 4,
    });
    expect(inn2.commentary).not.toContain("Back-to-back");

    // Four on ball 1 of cycle 2 must NOT trigger back-to-back fours
    const cycle2 = await gen({
      ...sampleBall,
      matchId: "m1",
      cycle: 2,
      innings: 2,
      seq: 3,
      runsOffBat: 4,
    });
    expect(cycle2.commentary).not.toContain("Back-to-back");

    // Four on ball 1 of a different match must NOT bleed context
    const otherMatch = await gen({
      ...sampleBall,
      matchId: "m2",
      cycle: 1,
      innings: 1,
      seq: 4,
      runsOffBat: 4,
    });
    expect(otherMatch.commentary).not.toContain("Back-to-back");

    // Second consecutive four inside the same (matchId, cycle, innings) DOES trigger it
    const sameScope = await gen({
      ...sampleBall,
      matchId: "m2",
      cycle: 1,
      innings: 1,
      seq: 5,
      runsOffBat: 4,
    });
    expect(sameScope.commentary).toContain("Back-to-back FOURs!");
  });

  it("returns llm commentary from mocked Gemini response and sends previousBalls", async () => {
    let capturedBody = "";
    const mockFetch = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return {
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: '  "Crisp drive by Kohli for four (18/0)!"\nIgnored second line  ' }],
              },
            },
          ],
        }),
      };
    }) as unknown as typeof fetch;

    const gen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
      aiOutcomes: "all",
      contextSize: 2,
      fetchFn: mockFetch,
    });
    await gen({ ...sampleBall, seq: 1, runsOffBat: 0, totalRuns: 0 });
    const res = await gen({ ...sampleBall, seq: 2, runsOffBat: 4, totalRuns: 4 });
    expect(res).toEqual({
      commentary: "Crisp drive by Kohli for four!",
      source: "llm",
    });

    const parsedBody = JSON.parse(capturedBody) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    const payload = JSON.parse(parsedBody.contents[0]!.parts[0]!.text) as {
      ball: { seq: number; scoreRuns: number; scoreWickets: number };
      previousBalls: Array<{ seq: number }>;
    };
    expect(payload.ball.seq).toBe(2);
    expect(payload.ball.scoreRuns).toBe(18);
    expect(payload.ball.scoreWickets).toBe(0);
    expect(payload.previousBalls.map((b) => b.seq)).toEqual([1]);
  });

  it("returns llm commentary from mocked OpenRouter response", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Kohli punches Bumrah for FOUR." } }],
      }),
    }) as unknown as typeof fetch;

    const gen = createCommentaryGenerator({
      provider: "openrouter",
      openrouterApiKey: "test-key",
      aiOutcomes: "all",
      fetchFn: mockFetch,
    });
    const res = await gen(sampleBall);
    expect(res).toEqual({
      commentary: "Kohli punches Bumrah for FOUR.",
      source: "llm",
    });
  });

  it("falls back to the other configured provider when preferred key is absent", async () => {
    const openrouterFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "OpenRouter fallback line." } }],
      }),
    }) as unknown as typeof fetch;

    const geminiPreferred = createCommentaryGenerator({
      provider: "gemini",
      groqApiKey: "",
      geminiApiKey: "",
      openrouterApiKey: "or-key",
      aiOutcomes: "all",
      fetchFn: openrouterFetch,
    });
    expect(await geminiPreferred(sampleBall)).toEqual({
      commentary: "OpenRouter fallback line.",
      source: "llm",
    });
    expect(openrouterFetch).toHaveBeenCalledTimes(1);

    const geminiFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "Gemini fallback line." }] } }],
      }),
    }) as unknown as typeof fetch;

    const openrouterPreferred = createCommentaryGenerator({
      provider: "openrouter",
      groqApiKey: "",
      openrouterApiKey: "",
      geminiApiKey: "gem-key",
      aiOutcomes: "all",
      fetchFn: geminiFetch,
    });
    expect(await openrouterPreferred(sampleBall)).toEqual({
      commentary: "Gemini fallback line.",
      source: "llm",
    });
    expect(geminiFetch).toHaveBeenCalledTimes(1);
  });

  it("drops overflow calls to fallback immediately when queue is full", async () => {
    const releaseResolvers: Array<() => void> = [];
    const mockFetch = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseResolvers.push(() =>
            resolve({
              ok: true,
              json: async () => ({
                candidates: [{ content: { parts: [{ text: "WICKET! Gone!" }] } }],
              }),
            }),
          );
        }),
    ) as unknown as typeof fetch;

    const gen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
      aiOutcomes: ["wicket"],
      maxConcurrent: 1,
      maxQueue: 0,
      timeoutMs: 500,
      fetchFn: mockFetch,
    });

    const wicketBall: BallCommentaryInput = {
      ...sampleBall,
      runsOffBat: 0,
      totalRuns: 0,
      isWicket: true,
      dismissalType: "bowled",
    };

    const first = gen({ ...wicketBall, seq: 1 });
    const overflow = await gen({ ...wicketBall, seq: 2 });
    expect(overflow.source).toBe("fallback");

    for (const r of releaseResolvers) r();
    const firstRes = await first;
    expect(firstRes.source).toBe("llm");
  });

  it("enforces timeoutMs across queue wait as well as provider execution", async () => {
    vi.useFakeTimers();
    try {
      // 1. Expired queue deadline: queued call never invokes fetchFn when slot frees at t=40
      const stuckFetch = vi.fn(
        () => new Promise<Response>(() => {}),
      ) as unknown as typeof fetch;

      const expiredGen = createCommentaryGenerator({
        provider: "gemini",
        geminiApiKey: "test-key",
        aiOutcomes: ["wicket"],
        maxConcurrent: 1,
        maxQueue: 5,
        timeoutMs: 40,
        fetchFn: stuckFetch,
      });

      const wicketBall: BallCommentaryInput = {
        ...sampleBall,
        runsOffBat: 0,
        totalRuns: 0,
        isWicket: true,
        dismissalType: "bowled",
      };

      const firstP = expiredGen({ ...wicketBall, seq: 1 });
      const queuedP = expiredGen({ ...wicketBall, seq: 2 });

      await vi.advanceTimersByTimeAsync(40);
      expect((await firstP).source).toBe("fallback");
      expect((await queuedP).source).toBe("fallback");
      expect(stuckFetch).toHaveBeenCalledTimes(1);

      // 2. Early slot release: queued call uses remaining budget (40 - 15 = 25ms)
      let callIndex = 0;
      const labels = ["Bowled him", "Stumps shattered"];
      const timedFetch = vi.fn(() => {
        const idx = ++callIndex;
        return new Promise((resolve) => {
          const delay = idx === 1 ? 15 : 10;
          setTimeout(() => {
            resolve({
              ok: true,
              json: async () => ({
                candidates: [{ content: { parts: [{ text: `WICKET! ${labels[idx - 1]}!` }] } }],
              }),
            });
          }, delay);
        });
      }) as unknown as typeof fetch;

      const sharedGen = createCommentaryGenerator({
        provider: "gemini",
        geminiApiKey: "test-key",
        aiOutcomes: ["wicket"],
        maxConcurrent: 1,
        maxQueue: 5,
        timeoutMs: 40,
        fetchFn: timedFetch,
      });

      const p1 = sharedGen({ ...wicketBall, seq: 1 });
      const p2 = sharedGen({ ...wicketBall, seq: 2 });

      await vi.advanceTimersByTimeAsync(25);
      expect(await p1).toEqual({ commentary: "WICKET! Bowled him!", source: "llm" });
      expect(await p2).toEqual({ commentary: "WICKET! Stumps shattered!", source: "llm" });
      expect(timedFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back cleanly on HTTP 500, malformed JSON, and timeout", async () => {
    // HTTP 500
    const errGen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
      aiOutcomes: "all",
      fetchFn: vi.fn().mockResolvedValue({ ok: false, status: 500 }) as unknown as typeof fetch,
    });
    expect((await errGen(sampleBall)).source).toBe("fallback");

    // Malformed JSON
    const badJsonGen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
      aiOutcomes: "all",
      fetchFn: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => {
          throw new Error("Invalid JSON");
        },
      }) as unknown as typeof fetch,
    });
    expect((await badJsonGen(sampleBall)).source).toBe("fallback");

    // Timeout
    const timeoutGen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
      aiOutcomes: "all",
      timeoutMs: 30,
      fetchFn: vi.fn(
        (_url: unknown, init?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      ) as unknown as typeof fetch,
    });
    const t0 = performance.now();
    const res = await timeoutGen(sampleBall);
    expect(res.source).toBe("fallback");
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it("resolves env aliases when canonical env vars are empty while preserving explicit config overrides", async () => {
    const prevEnv = {
      AI_PROVIDER: process.env.AI_PROVIDER,
      API_PROVIDER: process.env.API_PROVIDER,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      GEMINI_KEY: process.env.GEMINI_KEY,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      OPENROUTER_KEY: process.env.OPENROUTER_KEY,
    };

    try {
      process.env.AI_PROVIDER = "   ";
      process.env.API_PROVIDER = "gemini";
      process.env.GEMINI_API_KEY = "";
      process.env.GEMINI_KEY = "alias-gem-key";
      process.env.OPENROUTER_API_KEY = "";
      process.env.OPENROUTER_KEY = "alias-or-key";

      const geminiFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: "Alias Gemini commentary." }] } }],
        }),
      }) as unknown as typeof fetch;

      const envAliasGen = createCommentaryGenerator({
        aiOutcomes: "all",
        fetchFn: geminiFetch,
      });
      expect(await envAliasGen(sampleBall)).toEqual({
        commentary: "Alias Gemini commentary.",
        source: "llm",
      });
      expect(geminiFetch).toHaveBeenCalledTimes(1);

      // Explicit empty config overrides must still disable the provider even when env aliases exist
      const disabledGen = createCommentaryGenerator({
        provider: "gemini",
        groqApiKey: "",
        geminiApiKey: "",
        openrouterApiKey: "",
        aiOutcomes: "all",
        fetchFn: geminiFetch,
      });
      expect((await disabledGen(sampleBall)).source).toBe("fallback");
      expect(geminiFetch).toHaveBeenCalledTimes(1);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("calls Groq endpoint with Bearer auth and default model, handles 429, timeout, and ungrounded numbers", async () => {
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "WICKET! Bumrah removes Kohli (18/1)." } }],
      }),
    }) as unknown as typeof fetch;

    const gen = createCommentaryGenerator({
      provider: "groq",
      groqApiKey: "gsk-test-key",
      fetchFn: okFetch,
    });

    const wicketBall: BallCommentaryInput = {
      ...sampleBall,
      runsOffBat: 0,
      totalRuns: 0,
      isWicket: true,
      dismissalType: "bowled",
      scoreWickets: 1,
    };

    const okRes = await gen(wicketBall);
    expect(okRes).toEqual({
      commentary: "WICKET! Bumrah removes Kohli (18/1).",
      source: "llm",
    });
    expect(okFetch).toHaveBeenCalledTimes(1);
    const [url, init] = (okFetch as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer gsk-test-key");
    const parsedBody = JSON.parse(String(init.body)) as { model: string };
    expect(parsedBody.model).toBe("openai/gpt-oss-20b");

    // 429 fallback
    const rateLimitedFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ error: "rate limited" }),
    }) as unknown as typeof fetch;
    const gen429 = createCommentaryGenerator({
      provider: "groq",
      groqApiKey: "gsk-test-key",
      fetchFn: rateLimitedFetch,
    });
    const res429 = await gen429(wicketBall);
    expect(res429.source).toBe("fallback");
    expect(res429.commentary).toContain("WICKET!");

    // Timeout fallback
    const slowFetch = vi.fn(
      () => new Promise<Response>(() => {}),
    ) as unknown as typeof fetch;
    const genSlow = createCommentaryGenerator({
      provider: "groq",
      groqApiKey: "gsk-test-key",
      timeoutMs: 30,
      fetchFn: slowFetch,
    });
    const resSlow = await genSlow(wicketBall);
    expect(resSlow.source).toBe("fallback");

    // Ungrounded number rejection
    const hallucinatedFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "WICKET! A 148 kmph rocket!" } }],
      }),
    }) as unknown as typeof fetch;
    const genBad = createCommentaryGenerator({
      provider: "groq",
      groqApiKey: "gsk-test-key",
      fetchFn: hallucinatedFetch,
    });
    const resBad = await genBad(wicketBall);
    expect(resBad.source).toBe("fallback");
    expect(resBad.commentary).not.toContain("148");

    // Truncated reasoning output (finish_reason: "length") falls back cleanly
    const truncatedFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ finish_reason: "length", message: { content: "WICKET! Half" } }],
      }),
    }) as unknown as typeof fetch;
    const genTrunc = createCommentaryGenerator({
      provider: "groq",
      groqApiKey: "gsk-test-key",
      fetchFn: truncatedFetch,
    });
    const resTrunc = await genTrunc(wicketBall);
    expect(resTrunc.source).toBe("fallback");

    // Redundant leading over label and trailing score tag on non-wickets are stripped
    const boilerplateFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "stop",
            message: { content: "1.2 No ball! Bumrah oversteps (18/0)." },
          },
        ],
      }),
    }) as unknown as typeof fetch;
    const genBoiler = createCommentaryGenerator({
      provider: "groq",
      groqApiKey: "gsk-test-key",
      fetchFn: boilerplateFetch,
    });
    const resBoiler = await genBoiler({
      ...sampleBall,
      extrasType: "no_ball",
      extrasRuns: 1,
      runsOffBat: 0,
      totalRuns: 1,
    });
    expect(resBoiler).toEqual({
      commentary: "No ball! Bumrah oversteps.",
      source: "llm",
    });

    // Tag-only response ("1.2 (18/0).") must fall back instead of returning "." as llm
    const tagOnlyFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "stop",
            message: { content: "1.2 (18/0)." },
          },
        ],
      }),
    }) as unknown as typeof fetch;
    const genTagOnly = createCommentaryGenerator({
      provider: "groq",
      groqApiKey: "gsk-test-key",
      fetchFn: tagOnlyFetch,
    });
    const resTagOnly = await genTagOnly({
      ...sampleBall,
      extrasType: "no_ball",
      extrasRuns: 1,
      runsOffBat: 0,
      totalRuns: 1,
    });
    expect(resTagOnly.source).toBe("fallback");
    expect(resTagOnly.commentary).toContain("No ball");
  });

  it("prefers COMMENTARY_PROVIDER over AI_PROVIDER and defaults to groq when GROQ_API_KEY is set", async () => {
    const prevEnv = {
      COMMENTARY_PROVIDER: process.env.COMMENTARY_PROVIDER,
      AI_PROVIDER: process.env.AI_PROVIDER,
      GROQ_API_KEY: process.env.GROQ_API_KEY,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    };

    try {
      process.env.COMMENTARY_PROVIDER = "groq";
      process.env.AI_PROVIDER = "gemini";
      process.env.GROQ_API_KEY = "gsk-split";
      process.env.GEMINI_API_KEY = "gem-split";
      process.env.OPENROUTER_API_KEY = "or-split";

      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: "Split-routed Groq line." } }],
        }),
      }) as unknown as typeof fetch;

      const splitGen = createCommentaryGenerator({
        aiOutcomes: "all",
        fetchFn: fetchSpy,
      });
      const res = await splitGen(sampleBall);
      expect(res).toEqual({
        commentary: "Split-routed Groq line.",
        source: "llm",
      });
      const [calledUrl] = (fetchSpy as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
      expect(calledUrl).toBe("https://api.groq.com/openai/v1/chat/completions");

      // Default (no provider env) prefers groq over openrouter/gemini
      delete process.env.COMMENTARY_PROVIDER;
      delete process.env.AI_PROVIDER;
      const defaultRes = await splitGen(sampleBall);
      expect(defaultRes.source).toBe("llm");
      const [defaultUrl] = (fetchSpy as ReturnType<typeof vi.fn>).mock.calls[1] as [string];
      expect(defaultUrl).toBe("https://api.groq.com/openai/v1/chat/completions");
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
