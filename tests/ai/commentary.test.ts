import { describe, expect, it, vi } from "vitest";
import {
  buildFallbackCommentary,
  createCommentaryGenerator,
  type BallCommentaryInput,
} from "../../src/server/modules/ai/index.js";

const sampleBall: BallCommentaryInput = {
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
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 0, totalRuns: 0 })).toContain(
      "Dot ball",
    );
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 1, totalRuns: 1 })).toContain(
      "single",
    );
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 2, totalRuns: 2 })).toContain(
      "two runs",
    );
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 3, totalRuns: 3 })).toContain(
      "three",
    );
    expect(buildFallbackCommentary(sampleBall)).toContain("FOUR!");
    expect(buildFallbackCommentary({ ...sampleBall, runsOffBat: 6, totalRuns: 6 })).toContain(
      "SIX!",
    );
    expect(
      buildFallbackCommentary({
        ...sampleBall,
        runsOffBat: 0,
        extrasType: "wide",
        extrasRuns: 1,
        totalRuns: 1,
      }),
    ).toContain("Wide ball");
    expect(
      buildFallbackCommentary({
        ...sampleBall,
        runsOffBat: 1,
        extrasType: "no_ball",
        extrasRuns: 1,
        totalRuns: 2,
      }),
    ).toContain("No ball");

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
    }
  });
});

describe("BS-M5: createCommentaryGenerator", () => {
  it("returns fallback immediately when no API keys are configured", async () => {
    const gen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "",
      openrouterApiKey: "",
    });
    const res = await gen(sampleBall);
    expect(res.source).toBe("fallback");
    expect(res.commentary).toContain("FOUR!");
  });

  it("returns llm commentary from mocked Gemini response", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ text: "  Crisp drive\nby Kohli for four!  " }],
            },
          },
        ],
      }),
    }) as unknown as typeof fetch;

    const gen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
      fetchFn: mockFetch,
    });
    const res = await gen(sampleBall);
    expect(res).toEqual({
      commentary: "Crisp drive by Kohli for four!",
      source: "llm",
    });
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
      fetchFn: mockFetch,
    });
    const res = await gen(sampleBall);
    expect(res).toEqual({
      commentary: "Kohli punches Bumrah for FOUR.",
      source: "llm",
    });
  });

  it("falls back cleanly on HTTP 500, malformed JSON, and timeout", async () => {
    // HTTP 500
    const errGen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
      fetchFn: vi.fn().mockResolvedValue({ ok: false, status: 500 }) as unknown as typeof fetch,
    });
    expect((await errGen(sampleBall)).source).toBe("fallback");

    // Malformed JSON
    const badJsonGen = createCommentaryGenerator({
      provider: "gemini",
      geminiApiKey: "test-key",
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
});
