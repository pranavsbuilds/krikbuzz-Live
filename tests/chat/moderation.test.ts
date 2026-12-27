import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MODERATION_FALLBACK_MODEL,
  DEFAULT_MODERATION_MODEL,
  createModerationService,
} from "../../src/server/modules/chat/moderation.js";

function makeOpenRouterResponse(overrides: Partial<Record<string, number>> = {}) {
  const base: Record<string, number> = {
    threat_or_violence: 0.02,
    hate_or_identity_attack: 0.01,
    sexual_explicit: 0.01,
    harassment_or_severe_abuse: 0.05,
    spam_or_scam: 0.01,
    ...overrides,
  };
  return new Response(
    JSON.stringify({
      answers: Object.fromEntries(
        Object.entries(base).map(([k, v]) => [k, { type: "noul", noul: v }]),
      ),
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("M2: 3-stage hybrid moderation engine", () => {
  it("blocks spam links, Hinglish slurs, leetspeak, duplicate flood, and caps flood in Stage 1 without calling network", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const mod = createModerationService({
      openrouterApiKey: "test-key",
      fetchFn,
    });

    const cases: Array<[string, Parameters<typeof mod.moderateText>[1]]> = [
      ["Join free tips at https://t.me/betting123", undefined],
      ["Win money 100% sure on WhatsApp", undefined],
      ["tu ekdum chutiya hai", undefined],
      ["ch0tiya / b1tch", undefined],
      ["GO CSK", { isDuplicateFlood: true }],
      ["THIS IS ALL CAPS SPAM FLOODING THE ENTIRE CHAT RIGHT NOW", undefined],
      ["🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥", undefined],
    ];

    for (const [text, opts] of cases) {
      const res = await mod.moderateText(text, opts);
      expect(res.decision).toBe("block");
      expect(res.source).toBe("rules");
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("allows benign cricket banter without false positives", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeOpenRouterResponse({ harassment_or_severe_abuse: 0.25 }),
    );
    const mod = createModerationService({
      openrouterApiKey: "test-key",
      fetchFn,
    });

    const res = await mod.moderateText("MI is getting destroyed, awful bowling! What a class shot.");
    expect(res.decision).toBe("allow");
    expect(res.source).toBe("openrouter_decisions");
    expect(res.model).toBe(DEFAULT_MODERATION_MODEL);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("blocks targeted harassment via primary OpenRouter Decisions API", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeOpenRouterResponse({ harassment_or_severe_abuse: 0.88 }),
    );
    const mod = createModerationService({
      openrouterApiKey: "test-key",
      fetchFn,
    });

    const res = await mod.moderateText("You are pathetic trash, leave this chat forever");
    expect(res.decision).toBe("block");
    expect(res.source).toBe("openrouter_decisions");
    expect(res.category).toBe("harassment_or_severe_abuse");
    expect(res.model).toBe(DEFAULT_MODERATION_MODEL);
    expect(res.confidence).toBeCloseTo(0.88);
  });

  it("fails over to fallback decision model on HTTP 429 or malformed response", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      // Primary returns 429
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      // Fallback blocks
      .mockResolvedValueOnce(makeOpenRouterResponse({ threat_or_violence: 0.7 }));

    const mod = createModerationService({
      openrouterApiKey: "test-key",
      fetchFn,
    });

    const res = await mod.moderateText("watch what happens outside the gate");
    expect(res.decision).toBe("block");
    expect(res.model).toBe(DEFAULT_MODERATION_FALLBACK_MODEL);
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // Malformed primary response (probability out of range) triggers fallback
    const fetchMalformed = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ answers: { threat_or_violence: { type: "noul", noul: 1.5 } } }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(makeOpenRouterResponse());
    const mod2 = createModerationService({
      openrouterApiKey: "test-key",
      fetchFn: fetchMalformed,
    });
    const res2 = await mod2.moderateText("Nice cover drive!");
    expect(res2.decision).toBe("allow");
    expect(res2.model).toBe(DEFAULT_MODERATION_FALLBACK_MODEL);
  });

  it("supports OpenAI omni-moderation-latest adapter", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          results: [
            {
              category_scores: {
                hate: 0.62,
                harassment: 0.2,
                violence: 0.01,
                sexual: 0.0,
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const mod = createModerationService({
      primaryProvider: "openai",
      openaiApiKey: "sk-test",
      fetchFn,
    });

    const res = await mod.moderateText("hateful message targeting a group");
    expect(res.decision).toBe("block");
    expect(res.source).toBe("openai_moderation");
    expect(res.category).toBe("hate_or_identity_attack");
  });

  it("fails open to Stage 1 rules when all remote providers fail or keys are missing", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new Error("timeout"));
    const mod = createModerationService({
      openrouterApiKey: "test-key",
      openaiApiKey: "",
      fetchFn,
    });

    const res = await mod.moderateText("Exciting finish ahead!");
    expect(res.decision).toBe("allow");
    expect(res.source).toBe("fallback_rules");

    const noKeyMod = createModerationService({
      openrouterApiKey: "",
      openaiApiKey: "",
      fetchFn,
    });
    const resNoKey = await noKeyMod.moderateText("Great yorker!");
    expect(resNoKey.decision).toBe("allow");
    expect(resNoKey.source).toBe("fallback_rules");
  });

  it("L0 normalizes spaced tokens, repeated chars, combining marks, and zero-width chars before L1 rules", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const mod = createModerationService({
      openrouterApiKey: "test-key",
      fetchFn,
    });

    const obfuscatedCases = [
      "join for b e t t i n g tips",
      "k y s right now",
      "fuuuuuck\u2060 off",
      "b\u0301i\u0301t\u0301c\u0301h",
    ];

    for (const msg of obfuscatedCases) {
      const res = await mod.moderateText(msg);
      expect(res.decision).toBe("block");
      expect(res.source).toBe("rules");
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("uses Cloudflare Workers AI @cf/cloudflare/clef-flash when configured, supports choice action, and falls back to OpenRouter", async () => {
    const makeClefResponse = (
      noulOverrides: Partial<Record<string, number>> = {},
      action: { choice: string; probs: Record<string, number> } = {
        choice: "allow",
        probs: { allow: 0.92, review: 0.06, block: 0.02 },
      },
    ) => {
      const base: Record<string, number> = {
        threat_or_violence: 0.01,
        hate_or_identity_attack: 0.01,
        sexual_explicit: 0.01,
        harassment_or_severe_abuse: 0.03,
        spam_or_scam: 0.01,
        ...noulOverrides,
      };
      return new Response(
        JSON.stringify({
          success: true,
          result: {
            answers: {
              ...Object.fromEntries(
                Object.entries(base).map(([k, v]) => [k, { type: "noul", noul: v }]),
              ),
              action: { type: "choice", ...action },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const fetchFn = vi
      .fn<typeof fetch>()
      // 1. Clef-flash blocks threat_or_violence
      .mockResolvedValueOnce(makeClefResponse({ threat_or_violence: 0.86 }, {
        choice: "block",
        probs: { allow: 0.04, review: 0.1, block: 0.86 },
      }))
      // 2. Clef-flash flags gray-zone review without blocking
      .mockResolvedValueOnce(makeClefResponse({ harassment_or_severe_abuse: 0.45 }, {
        choice: "review",
        probs: { allow: 0.35, review: 0.5, block: 0.15 },
      }))
      // 3. Clef-flash fails (429) -> falls back to OpenRouter Decisions
      .mockResolvedValueOnce(new Response("busy", { status: 429 }))
      .mockResolvedValueOnce(makeOpenRouterResponse({ harassment_or_severe_abuse: 0.9 }));

    const mod = createModerationService({
      cloudflareAccountId: "cf-acct-123",
      cloudflareApiToken: "cf-tok-xyz",
      openrouterApiKey: "or-key",
      fetchFn,
    });

    const blocked = await mod.moderateText("I will find you after the match");
    expect(blocked.decision).toBe("block");
    expect(blocked.source).toBe("cloudflare_clef");
    expect(blocked.category).toBe("threat_or_violence");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://api.cloudflare.com/client/v4/accounts/cf-acct-123/ai/run/@cf/cloudflare/clef-flash",
    );
    const parsedBody = JSON.parse(String(init?.body)) as {
      rejectIfBusy?: boolean;
      state?: { message?: string };
      questions?: { action?: { type?: string } };
    };
    expect(parsedBody.rejectIfBusy).toBe(true);
    expect(parsedBody.state?.message).toBe("I will find you after the match");
    expect(parsedBody.questions?.action?.type).toBe("choice");

    const reviewed = await mod.moderateText("that umpire is completely blind today");
    expect(reviewed.decision).toBe("allow");
    expect(reviewed.source).toBe("cloudflare_clef");
    expect(reviewed.flaggedForReview).toBe(true);

    const fallbackRes = await mod.moderateText("pathetic loser fan");
    expect(fallbackRes.decision).toBe("block");
    expect(fallbackRes.source).toBe("openrouter_decisions");
  });
});
