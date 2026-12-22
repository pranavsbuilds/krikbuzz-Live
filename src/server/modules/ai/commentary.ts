import type { CommentarySource } from "../matches/types.js";
import { buildFallbackCommentary, type BallCommentaryInput } from "./templates.js";

export interface CommentaryResult {
  commentary: string;
  source: CommentarySource;
}

export interface CommentaryGeneratorConfig {
  provider?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  openrouterApiKey?: string;
  openrouterModel?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export type CommentaryGenerator = (
  ball: BallCommentaryInput,
) => Promise<CommentaryResult>;

function sanitizeSingleLine(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").replace(/^["']|["']$/g, "").trim();
  return oneLine.slice(0, 180);
}

function buildPrompt(ball: BallCommentaryInput): string {
  const fact = JSON.stringify({
    over: ball.overLabel,
    batter: ball.batterName,
    bowler: ball.bowlerName,
    runsOffBat: ball.runsOffBat,
    extrasType: ball.extrasType,
    extrasRuns: ball.extrasRuns,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    dismissalType: ball.dismissalType,
    score: `${ball.scoreRuns}/${ball.scoreWickets}`,
  });

  return [
    "Write exactly ONE crisp line of cricket commentary (max 20 words).",
    "Use ONLY the facts in the JSON below. Never invent player stats, previous balls, or fielders.",
    `Ball facts: ${fact}`,
  ].join("\n");
}

async function callGemini(
  prompt: string,
  apiKey: string,
  model: string,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<string | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model,
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetchFn(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 48, temperature: 0.4 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  return typeof text === "string" && text.trim().length > 0
    ? sanitizeSingleLine(text)
    : null;
}

async function callOpenRouter(
  prompt: string,
  apiKey: string,
  model: string,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<string | null> {
  const res = await fetchFn("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: 48,
      temperature: 0.4,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content;
  return typeof text === "string" && text.trim().length > 0
    ? sanitizeSingleLine(text)
    : null;
}

/**
 * Creates a non-throwing async ball commentary generator.
 * Falls back immediately to grounded template commentary if API key is missing,
 * request times out, provider returns non-2xx, or JSON is malformed.
 */
export function createCommentaryGenerator(
  config: CommentaryGeneratorConfig = {},
): CommentaryGenerator {
  return async (ball: BallCommentaryInput): Promise<CommentaryResult> => {
    const provider = (
      config.provider ??
      process.env.AI_PROVIDER ??
      "gemini"
    ).toLowerCase();
    const geminiApiKey = config.geminiApiKey ?? process.env.GEMINI_API_KEY?.trim();
    const openrouterApiKey =
      config.openrouterApiKey ?? process.env.OPENROUTER_API_KEY?.trim();
    const geminiModel =
      config.geminiModel ?? process.env.GEMINI_MODEL ?? "gemini-2.0-flash";
    const openrouterModel =
      config.openrouterModel ??
      process.env.OPENROUTER_MODEL ??
      "google/gemini-2.0-flash-001";
    const timeoutMs =
      config.timeoutMs ?? Number(process.env.AI_TIMEOUT_MS || 4000);
    const fetchFn = config.fetchFn ?? fetch;

    const fallback = (): CommentaryResult => ({
      commentary: buildFallbackCommentary(ball),
      source: "fallback",
    });

    const prompt = buildPrompt(ball);

    try {
      if (provider === "gemini" && geminiApiKey) {
        const text = await callGemini(prompt, geminiApiKey, geminiModel, timeoutMs, fetchFn);
        if (text) return { commentary: text, source: "llm" };
      } else if (provider === "openrouter" && openrouterApiKey) {
        const text = await callOpenRouter(
          prompt,
          openrouterApiKey,
          openrouterModel,
          timeoutMs,
          fetchFn,
        );
        if (text) return { commentary: text, source: "llm" };
      } else if (geminiApiKey) {
        const text = await callGemini(prompt, geminiApiKey, geminiModel, timeoutMs, fetchFn);
        if (text) return { commentary: text, source: "llm" };
      } else if (openrouterApiKey) {
        const text = await callOpenRouter(
          prompt,
          openrouterApiKey,
          openrouterModel,
          timeoutMs,
          fetchFn,
        );
        if (text) return { commentary: text, source: "llm" };
      }
    } catch {
      // Never throw on AI errors or timeouts; degrade cleanly to grounded template.
    }

    return fallback();
  };
}

export const generateBallCommentary: CommentaryGenerator =
  createCommentaryGenerator();
