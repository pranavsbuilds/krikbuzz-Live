import type { CommentarySource } from "../matches/types.js";
import {
  buildFallbackCommentary,
  outcomeKey,
  type BallCommentaryInput,
} from "./templates.js";

export interface CommentaryResult {
  commentary: string;
  source: CommentarySource;
}

export interface CommentaryGeneratorConfig {
  provider?: string;
  groqApiKey?: string;
  groqModel?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  openrouterApiKey?: string;
  openrouterModel?: string;
  /** Hard time limit (ms) for one AI commentary call. Default 1500 ms. */
  timeoutMs?: number;
  /** Outcome keys sent to the AI. Default: ["wicket", "no_ball"]. Pass "all" to send every ball. */
  aiOutcomes?: string[] | "all";
  /** Maximum concurrent in-flight AI requests. Default 2. */
  maxConcurrent?: number;
  /** Maximum queued AI requests before falling back immediately to templates. Default 20. */
  maxQueue?: number;
  /** Earlier same-innings balls kept per (matchId, cycle, innings) for streak context. Default 4. */
  contextSize?: number;
  fetchFn?: typeof fetch;
}

export type CommentaryGenerator = (
  ball: BallCommentaryInput,
) => Promise<CommentaryResult>;

export const DEFAULT_AI_OUTCOMES = ["wicket", "no_ball"] as const;
export const DEFAULT_COMMENTARY_TIMEOUT_MS = 1500;
export const DEFAULT_MAX_CONCURRENT = 2;
export const DEFAULT_MAX_QUEUE = 20;
export const DEFAULT_CONTEXT_SIZE = 4;
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b";

const COMMENTARY_SYSTEM =
  "You are a live cricket commentator with a crisp, punchy broadcast style. " +
  "Write one short line for the new ball, at most 16 words. " +
  'You get the new ball in "ball" and a few earlier same-innings balls in "previousBalls" (oldest first). ' +
  "The UI header already shows the over number and Bowler to Batter, so do NOT start with the over number and do NOT end with a score tag like (45/2). " +
  "Only mention the score naturally on wickets. " +
  "When it fits, add colour from the context: streaks, back-to-back boundaries, a wicket after a big hit, pressure after dots. " +
  "Use ONLY facts in ball and previousBalls (including scoreRuns/scoreWickets and dismissalType when present). " +
  "Do not invent names, shots, fielders, gloves, pitch behavior, speeds, distances, milestones (fifty/century/hat-trick/maiden), or narrative events. " +
  "Do not add up runs and do not state any number, total or average that is not already in ball or previousBalls. " +
  "No emojis. Output only the line, with no quotes and no extra text.";

function normalizeOutcomeToken(token: string): string {
  const lower = token.trim().toLowerCase();
  if (lower === "noball") return "no_ball";
  return lower;
}

export function parseAiOutcomes(raw?: string | string[] | "all"): Set<string> | "all" {
  if (raw === "all") return "all";
  if (Array.isArray(raw)) {
    const tokens = raw.map(normalizeOutcomeToken).filter(Boolean);
    if (tokens.includes("all")) return "all";
    return new Set(tokens);
  }
  const source = typeof raw === "string" ? raw : process.env.COMMENTARY_AI_OUTCOMES;
  if (source === undefined || source.trim() === "") {
    return new Set(DEFAULT_AI_OUTCOMES);
  }
  const tokens = source.split(",").map(normalizeOutcomeToken).filter(Boolean);
  if (tokens.includes("all")) return "all";
  return new Set(tokens);
}

/** Only structured ball facts exposed to the AI model and allowed by the number grounder. */
export function ballFacts(ball: BallCommentaryInput): Record<string, unknown> {
  return {
    seq: ball.seq,
    innings: ball.innings,
    over: ball.overLabel,
    batter: ball.batterName,
    bowler: ball.bowlerName,
    runsOffBat: ball.runsOffBat,
    extrasType: ball.extrasType,
    extrasRuns: ball.extrasRuns,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    dismissalType: ball.dismissalType,
    scoreRuns: ball.scoreRuns,
    scoreWickets: ball.scoreWickets,
  };
}

const EMOJI_RE = /\p{Extended_Pictographic}/u;
const UNSUPPORTED_UNIT_RE = /\b(?:km\/?h|kmph|kph|mph|met(?:er|re)s?|yards?)\b|\d+\s?m\b/i;
const UNSUPPORTED_MILESTONE_RE =
  /\b(?:fifty|half[- ]century|century|hundred|ton|hat[- ]?trick|maiden)\b/i;
const NON_GROUNDING_KEYS = new Set(["seq", "cycle"]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strips redundant leading over label and (for non-wickets) trailing "(runs/wkts)"
 * tags so LLM lines match the feed UI cleanly.
 */
function normalizeCommentaryText(line: string, ball: BallCommentaryInput): string {
  let out = line.trim();
  if (ball.overLabel) {
    const leadingOver = new RegExp(`^${escapeRegExp(ball.overLabel)}\\s*[:—–-]?\\s+`);
    out = out.replace(leadingOver, "").trim();
  }
  if (!ball.isWicket) {
    const scoreTag = `(${ball.scoreRuns}/${ball.scoreWickets})`;
    const trailingScore = new RegExp(`\\s*${escapeRegExp(scoreTag)}\\s*([.!?]?)$`);
    out = out
      .replace(trailingScore, (_match, punct: string, offset: number) =>
        offset > 0 ? punct : "",
      )
      .trim();
  }
  return /[A-Za-z0-9]/.test(out) ? out : "";
}

/**
 * Sanitizes an LLM output down to a single safe broadcast line.
 * Rejects empty lines, emojis, lines > 200 chars, > 30 words, or "unanswerable" refusals.
 */
export function cleanLine(raw: string | null): string | null {
  if (!raw) return null;
  const firstLine = raw.trim().split(/\r?\n/)[0] ?? "";
  const line = firstLine.replace(/^["'`*_\s]+|["'`*_\s]+$/g, "").trim();
  if (!line) return null;
  if (line.length > 200) return null;
  if (line.split(/\s+/).length > 30) return null;
  if (/unanswerable/i.test(line)) return null;
  if (EMOJI_RE.test(line)) return null;
  return line;
}

const NUMBER_TOKEN_RE = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

function parseNumberToken(token: string): number {
  return Number(token.replaceAll(",", ""));
}

/**
 * Grounding check for one commentary line:
 * - Rejects speed/distance units and unsupported milestone words (fifty, century, maiden, hat-trick)
 * - Every numeric token must exist in the current ball's cricket facts or previousBalls,
 *   excluding internal IDs (`seq`, `cycle`).
 */
export function lineIsGrounded(
  line: string,
  ball: BallCommentaryInput,
  previousBalls: BallCommentaryInput[] = [],
): boolean {
  if (UNSUPPORTED_UNIT_RE.test(line)) return false;
  if (UNSUPPORTED_MILESTONE_RE.test(line)) return false;

  const allowed = new Set<number>();
  const collect = (value: unknown): void => {
    if (typeof value === "number" && Number.isFinite(value)) {
      allowed.add(value);
    } else if (typeof value === "string") {
      for (const m of value.matchAll(NUMBER_TOKEN_RE)) {
        allowed.add(parseNumberToken(m[0]));
      }
    } else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (NON_GROUNDING_KEYS.has(k)) continue;
        collect(v);
      }
    }
  };

  collect(ballFacts(ball));
  for (const prev of previousBalls) collect(ballFacts(prev));

  for (const m of line.matchAll(NUMBER_TOKEN_RE)) {
    const n = parseNumberToken(m[0]);
    if (!allowed.has(n)) return false;
  }
  return true;
}

function firstNonEmptyEnv(...names: string[]): string {
  for (const name of names) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  return "";
}

function resolveTimeoutMs(configTimeoutMs?: number): number {
  if (configTimeoutMs !== undefined && Number.isFinite(configTimeoutMs) && configTimeoutMs > 0) {
    return configTimeoutMs;
  }
  const envRaw = firstNonEmptyEnv("COMMENTARY_TIMEOUT_MS", "AI_TIMEOUT_MS");
  if (envRaw) {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_COMMENTARY_TIMEOUT_MS;
}

async function withTimeout<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function callGemini(
  userPayload: string,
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
      systemInstruction: { parts: [{ text: COMMENTARY_SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: userPayload }] }],
      generationConfig: { maxOutputTokens: 48, temperature: 0.3 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as {
    candidates?: Array<{
      finishReason?: string;
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS") return null;
  const parts = candidate?.content?.parts;
  if (!Array.isArray(parts)) return null;
  const text = parts
    .map((p) => (typeof p?.text === "string" ? p.text : ""))
    .join("")
    .trim();
  return text.length > 0 ? text : null;
}

async function callOpenRouter(
  userPayload: string,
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
      messages: [
        { role: "system", content: COMMENTARY_SYSTEM },
        { role: "user", content: userPayload },
      ],
      max_tokens: 96,
      temperature: 0.3,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as {
    choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
  };
  const choice = data.choices?.[0];
  if (choice?.finish_reason === "length") return null;
  const text = choice?.message?.content;
  return typeof text === "string" && text.trim().length > 0 ? text : null;
}

async function callGroq(
  userPayload: string,
  apiKey: string,
  model: string,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<string | null> {
  const res = await fetchFn("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: COMMENTARY_SYSTEM },
        { role: "user", content: userPayload },
      ],
      max_tokens: 160,
      temperature: 0.3,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) return null;
  const data = (await res.json()) as {
    choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
  };
  const choice = data.choices?.[0];
  if (choice?.finish_reason === "length") return null;
  const text = choice?.message?.content;
  return typeof text === "string" && text.trim().length > 0 ? text : null;
}

interface ActiveContext {
  scopeKey: string;
  balls: BallCommentaryInput[];
}

/**
 * Creates a non-throwing async ball commentary generator with:
 * - Selective AI routing (default: wicket, no_ball; common balls use templates)
 * - Per-(matchId, cycle, innings) rolling context buffer (default 4 balls)
 * - Multi-variant + streak-aware grounded templates
 * - Bounded concurrency queue (maxConcurrent=2, maxQueue=20)
 * - Hard timeout (default 1500 ms) and programmatic number-grounding verification
 */
export function createCommentaryGenerator(
  config: CommentaryGeneratorConfig = {},
): CommentaryGenerator {
  const maxConcurrent = Math.max(1, config.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
  const maxQueue = Math.max(0, config.maxQueue ?? DEFAULT_MAX_QUEUE);
  const contextSize = Math.max(0, config.contextSize ?? DEFAULT_CONTEXT_SIZE);

  // Keyed by matchId; when (cycle, innings) changes, the buffer resets automatically
  // so streaks never bleed across innings/rollovers and memory stays bounded per match.
  const contexts = new Map<string, ActiveContext>();
  let inFlight = 0;
  const queue: Array<() => void> = [];

  const drain = (): void => {
    while (inFlight < maxConcurrent && queue.length > 0) {
      const start = queue.shift()!;
      inFlight += 1;
      start();
    }
  };

  const snapshotAndRemember = (ball: BallCommentaryInput): BallCommentaryInput[] => {
    if (contextSize === 0) return [];
    const matchKey = ball.matchId ?? "__default__";
    const scopeKey = `${ball.cycle ?? 0}:${ball.innings}`;
    let entry = contexts.get(matchKey);
    if (!entry || entry.scopeKey !== scopeKey) {
      entry = { scopeKey, balls: [] };
      contexts.set(matchKey, entry);
    }
    const snapshot = entry.balls.slice(-contextSize);
    entry.balls.push(ball);
    if (entry.balls.length > contextSize) {
      entry.balls.splice(0, entry.balls.length - contextSize);
    }
    return snapshot;
  };

  const acquireSlot = (
    run: (remainingMs: number) => Promise<CommentaryResult>,
    fallback: CommentaryResult,
    timeoutMs: number,
  ): Promise<CommentaryResult> => {
    const deadline = Date.now() + timeoutMs;
    if (inFlight < maxConcurrent) {
      inFlight += 1;
      return run(timeoutMs).finally(() => {
        inFlight -= 1;
        drain();
      });
    }
    if (queue.length >= maxQueue) {
      return Promise.resolve(fallback);
    }
    return new Promise<CommentaryResult>((resolve) => {
      let settled = false;
      const start = () => {
        if (settled) {
          inFlight -= 1;
          drain();
          return;
        }
        settled = true;
        clearTimeout(waitTimer);
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          resolve(fallback);
          inFlight -= 1;
          drain();
          return;
        }
        void run(remainingMs)
          .then(resolve)
          .catch(() => resolve(fallback))
          .finally(() => {
            inFlight -= 1;
            drain();
          });
      };
      const waitTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const idx = queue.indexOf(start);
        if (idx !== -1) queue.splice(idx, 1);
        resolve(fallback);
      }, timeoutMs);
      queue.push(start);
    });
  };

  return async (ball: BallCommentaryInput): Promise<CommentaryResult> => {
    const previous = snapshotAndRemember(ball);
    const fallback: CommentaryResult = {
      commentary: buildFallbackCommentary(ball, previous),
      source: "fallback",
    };

    const aiOutcomes = parseAiOutcomes(config.aiOutcomes);
    const key = outcomeKey(ball);
    if (aiOutcomes !== "all" && !aiOutcomes.has(key)) {
      return fallback;
    }

    const provider = (
      config.provider !== undefined
        ? config.provider
        : firstNonEmptyEnv("COMMENTARY_PROVIDER", "AI_PROVIDER", "API_PROVIDER")
    )
      .trim()
      .toLowerCase();
    const groqApiKey = (
      config.groqApiKey !== undefined
        ? config.groqApiKey
        : firstNonEmptyEnv("GROQ_API_KEY", "GROQ_KEY")
    ).trim();
    const geminiApiKey = (
      config.geminiApiKey !== undefined
        ? config.geminiApiKey
        : firstNonEmptyEnv("GEMINI_API_KEY", "GEMINI_KEY")
    ).trim();
    const openrouterApiKey = (
      config.openrouterApiKey !== undefined
        ? config.openrouterApiKey
        : firstNonEmptyEnv("OPENROUTER_API_KEY", "OPENROUTER_KEY")
    ).trim();
    const groqModel =
      config.groqModel?.trim() || firstNonEmptyEnv("GROQ_MODEL") || DEFAULT_GROQ_MODEL;
    const geminiModel =
      config.geminiModel?.trim() || firstNonEmptyEnv("GEMINI_MODEL") || "gemini-3.5-flash-lite";
    const openrouterModel =
      config.openrouterModel?.trim() ||
      firstNonEmptyEnv("OPENROUTER_MODEL") ||
      "google/gemini-2.0-flash-001";
    const timeoutMs = resolveTimeoutMs(config.timeoutMs);
    const fetchFn = config.fetchFn ?? fetch;

    const firstAvailable = (): "groq" | "gemini" | "openrouter" | null => {
      if (groqApiKey) return "groq";
      if (openrouterApiKey) return "openrouter";
      if (geminiApiKey) return "gemini";
      return null;
    };

    let selectedProvider: "groq" | "gemini" | "openrouter" | null = null;
    if (provider === "groq") {
      selectedProvider = groqApiKey ? "groq" : firstAvailable();
    } else if (provider === "gemini") {
      selectedProvider = geminiApiKey ? "gemini" : firstAvailable();
    } else if (provider === "openrouter") {
      selectedProvider = openrouterApiKey ? "openrouter" : firstAvailable();
    } else {
      selectedProvider = firstAvailable();
    }

    if (!selectedProvider) {
      return fallback;
    }

    const userPayload = JSON.stringify({
      ball: ballFacts(ball),
      previousBalls: previous.map(ballFacts),
    });

    return acquireSlot(
      async (remainingMs) => {
        try {
          const raw = await withTimeout(
            selectedProvider === "groq"
              ? callGroq(userPayload, groqApiKey, groqModel, remainingMs, fetchFn)
              : selectedProvider === "gemini"
                ? callGemini(userPayload, geminiApiKey, geminiModel, remainingMs, fetchFn)
                : callOpenRouter(
                    userPayload,
                    openrouterApiKey,
                    openrouterModel,
                    remainingMs,
                    fetchFn,
                  ),
            remainingMs,
          );
          const cleaned = cleanLine(raw);
          const normalized = cleaned ? normalizeCommentaryText(cleaned, ball) : null;
          if (normalized && lineIsGrounded(normalized, ball, previous)) {
            return { commentary: normalized, source: "llm" };
          }
        } catch {
          // Never throw on AI errors or timeouts; degrade cleanly to grounded template.
        }
        return fallback;
      },
      fallback,
      timeoutMs,
    );
  };
}

export const generateBallCommentary: CommentaryGenerator =
  createCommentaryGenerator();
