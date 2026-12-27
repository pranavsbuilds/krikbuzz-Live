import { Router, type RequestHandler } from "express";
import type { AuthenticatedRequest } from "../auth/middleware.js";
import type { ModerationService } from "../chat/moderation.js";
import { REPEAT_OFFENDER_THRESHOLD, type ChatStore } from "../chat/types.js";
import type { BallRecord, MatchRecord, MatchStore } from "../matches/types.js";
import type { FixtureRecord, TournamentRecord } from "../simulator/tournament.js";
import { computeRunRate, computeScorecard, type DetailedScorecard } from "../stats/scorecard.js";
import { DEFAULT_GROQ_MODEL } from "./commentary.js";

export const REFUSAL = "I cannot answer that from the match data.";
export const DEFAULT_ASK_TIMEOUT_MS = 5000;
export const DEFAULT_ASK_MAX_QUESTION_LENGTH = 300;
export const DEFAULT_ASK_RATE_LIMIT_PER_MIN = 5;
export const DEFAULT_RATE_LIMIT_MAX_KEYS = 5_000;
export const DEFAULT_ASK_MAX_ANSWER_LENGTH = 400;

export type AskProviderName = "gemini" | "groq" | "openrouter";

export interface ToolSchema {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: string; description?: string }>;
    required?: string[];
  };
}

export type ToolPick =
  | { kind: "tool"; name: string; args: Record<string, unknown>; provider: AskProviderName }
  | { kind: "refuse"; provider: AskProviderName };

export interface AskProviderAdapter {
  readonly name: AskProviderName;
  pickTool(req: {
    system: string;
    user: string;
    tools: ToolSchema[];
    timeoutMs: number;
  }): Promise<ToolPick | null>;
  generate(req: {
    system: string;
    user: string;
    temperature?: number;
    maxTokens?: number;
    timeoutMs: number;
  }): Promise<string | null>;
}

export interface AskResponse {
  matchId: string;
  cycle: number;
  answer: string;
  refused: boolean;
  source: "llm" | "fallback";
  provider?: AskProviderName;
  tool?: string;
}

export interface AskMatchOptions {
  cycle?: number;
  providers?: AskProviderAdapter[];
  timeoutMs?: number;
  maxQuestionLength?: number;
  onActivity?: (matchId?: string) => void;
}

export interface AiRouterConfig {
  store: MatchStore;
  onActivity?: (matchId?: string) => void;
  providers?: AskProviderAdapter[];
  timeoutMs?: number;
  maxQuestionLength?: number;
  rateLimitPerMin?: number;
  rateLimitWindowMs?: number;
  rateLimitMaxKeys?: number;
  optionalAuth?: RequestHandler;
  moderationService?: ModerationService;
  chatStore?: ChatStore;
}

interface MatchTool extends ToolSchema {
  run(args: Record<string, unknown>): unknown;
  answer(result: unknown): string | null;
}

const TOOL_SYSTEM =
  "You route a cricket fan's question to exactly one read-only tool. " +
  "Pick the tool that can answer the question from stored match data. " +
  "If no tool can answer it (e.g., weather, future outcomes, career stats, ages, pitch reports, trivia), " +
  "do not call a tool and reply UNANSWERABLE. " +
  "Never guess values and never call a tool that does not fit.";

const ANSWER_SYSTEM =
  "You answer a cricket fan's question using ONLY the JSON data provided. " +
  "Use only numbers that appear in the JSON. Do not calculate or invent new numbers. " +
  "Do not mention players or facts that are not in the JSON. " +
  "Reply in one or two short sentences. " +
  "If the JSON cannot answer the question, reply exactly UNANSWERABLE.";

const NUMBER_TOKEN_RE = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

function parseNumberToken(token: string): number {
  return Number(token.replaceAll(",", ""));
}

/** Extract all numeric tokens from text, e.g. "45/3 in 5.2 overs" -> [45, 3, 5.2]. */
export function numbersInText(text: string): number[] {
  return [...text.matchAll(NUMBER_TOKEN_RE)].map((m) => parseNumberToken(m[0]));
}

const UNSUPPORTED_UNIT_RE = /\b(?:km\/?h|kmph|kph|mph|met(?:er|re)s?|yards?)\b|\d+\s?m\b/i;
const NON_GROUNDING_KEYS = new Set(["seq", "cycle"]);

/** Collect every finite number inside a tool result, excluding internal IDs (`seq`, `cycle`). */
export function collectNumbers(value: unknown): number[] {
  const out: number[] = [];
  const visit = (v: unknown): void => {
    if (typeof v === "number" && Number.isFinite(v)) out.push(v);
    else if (typeof v === "string") out.push(...numbersInText(v));
    else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === "object") {
      for (const [k, entry] of Object.entries(v as Record<string, unknown>)) {
        if (NON_GROUNDING_KEYS.has(k)) continue;
        visit(entry);
      }
    }
  };
  visit(value);
  return out;
}

/**
 * Hard guard against hallucinated stats: rejects unsupported speed/distance units
 * and requires every number in `answer` to appear in `toolResult` (within 0.005 float tolerance).
 */
export function answerIsGrounded(answer: string, toolResult: unknown): boolean {
  if (UNSUPPORTED_UNIT_RE.test(answer)) return false;
  const allowed = collectNumbers(toolResult);
  for (const n of numbersInText(answer)) {
    const found = allowed.some((a) => Math.abs(a - n) < 0.005);
    if (!found) return false;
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

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.trunc(parsed);
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

class OpenAiCompatibleAskAdapter implements AskProviderAdapter {
  constructor(
    readonly name: "groq" | "openrouter",
    private readonly url: string,
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetchFn: typeof fetch,
  ) {}

  async generate(req: {
    system: string;
    user: string;
    temperature?: number;
    maxTokens?: number;
    timeoutMs: number;
  }): Promise<string | null> {
    try {
      const res = await this.fetchFn(this.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.user },
          ],
          temperature: req.temperature ?? 0,
          max_tokens: req.maxTokens ?? 256,
        }),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        choices?: Array<{ finish_reason?: string; message?: { content?: unknown } }>;
      };
      const choice = data.choices?.[0];
      if (choice?.finish_reason === "length") return null;
      const text = choice?.message?.content;
      return typeof text === "string" && text.trim().length > 0 ? text : null;
    } catch {
      return null;
    }
  }

  async pickTool(req: {
    system: string;
    user: string;
    tools: ToolSchema[];
    timeoutMs: number;
  }): Promise<ToolPick | null> {
    try {
      const res = await this.fetchFn(this.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.user },
          ],
          tools: req.tools.map((t) => ({
            type: "function",
            function: {
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            },
          })),
          tool_choice: "auto",
          temperature: 0,
          max_tokens: 256,
        }),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        choices?: Array<{
          finish_reason?: string;
          message?: {
            content?: unknown;
            tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
          };
        }>;
      };
      const choice = data.choices?.[0];
      const call = choice?.message?.tool_calls?.[0]?.function;
      if (!call?.name) {
        if (choice?.finish_reason === "length") return null;
        const text =
          typeof choice?.message?.content === "string" ? choice.message.content.trim() : "";
        if (!text) return null;
        return { kind: "refuse", provider: this.name };
      }
      return {
        kind: "tool",
        name: call.name,
        args: parseToolArgs(call.arguments),
        provider: this.name,
      };
    } catch {
      return null;
    }
  }
}

class GeminiAskAdapter implements AskProviderAdapter {
  readonly name = "gemini" as const;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetchFn: typeof fetch,
  ) {}

  async generate(req: {
    system: string;
    user: string;
    temperature?: number;
    maxTokens?: number;
    timeoutMs: number;
  }): Promise<string | null> {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        this.model,
      )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
      const res = await this.fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: "user", parts: [{ text: req.user }] }],
          generationConfig: {
            temperature: req.temperature ?? 0,
            maxOutputTokens: req.maxTokens ?? 256,
          },
        }),
        signal: AbortSignal.timeout(req.timeoutMs),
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
      const text = candidate?.content?.parts
        ?.map((p) => (typeof p?.text === "string" ? p.text : ""))
        .join("")
        .trim();
      return text ? text : null;
    } catch {
      return null;
    }
  }

  async pickTool(req: {
    system: string;
    user: string;
    tools: ToolSchema[];
    timeoutMs: number;
  }): Promise<ToolPick | null> {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        this.model,
      )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
      const res = await this.fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: "user", parts: [{ text: req.user }] }],
          tools: [
            {
              functionDeclarations: req.tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              })),
            },
          ],
          generationConfig: { temperature: 0, maxOutputTokens: 256 },
        }),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        candidates?: Array<{
          finishReason?: string;
          content?: {
            parts?: Array<{
              text?: string;
              functionCall?: { name?: string; args?: unknown };
            }>;
          };
        }>;
      };
      const candidate = data.candidates?.[0];
      const parts = candidate?.content?.parts ?? [];
      const call = parts.find((p) => p.functionCall)?.functionCall;
      if (!call?.name) {
        if (candidate?.finishReason === "MAX_TOKENS") return null;
        const text = parts
          .map((p) => (typeof p?.text === "string" ? p.text : ""))
          .join("")
          .trim();
        if (!text) return null;
        return { kind: "refuse", provider: this.name };
      }
      return {
        kind: "tool",
        name: call.name,
        args: parseToolArgs(call.args),
        provider: this.name,
      };
    } catch {
      return null;
    }
  }
}

/**
 * Builds ordered Ask-the-Match providers from env.
 * Split routing defaults to Gemini first (so background Groq commentary never starves Q&A),
 * followed by Groq and OpenRouter as secondary fallbacks on 429/5xx.
 */
export function createAskProvidersFromEnv(
  env: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch,
): AskProviderAdapter[] {
  const get = (...keys: string[]): string => {
    for (const k of keys) {
      const v = env[k]?.trim();
      if (v) return v;
    }
    return "";
  };

  const preferred = get("ASK_PROVIDER", "AI_PROVIDER").toLowerCase();
  const geminiKey = get("GEMINI_API_KEY", "GEMINI_KEY");
  const groqKey = get("GROQ_API_KEY", "GROQ_KEY");
  const openrouterKey = get("OPENROUTER_API_KEY", "OPENROUTER_KEY");

  const geminiModel = get("GEMINI_MODEL") || "gemini-3.5-flash-lite";
  const groqModel = get("GROQ_MODEL") || DEFAULT_GROQ_MODEL;
  const openrouterModel = get("OPENROUTER_MODEL") || "google/gemini-2.0-flash-001";

  const available = new Map<AskProviderName, AskProviderAdapter>();
  if (geminiKey) available.set("gemini", new GeminiAskAdapter(geminiKey, geminiModel, fetchFn));
  if (groqKey) {
    available.set(
      "groq",
      new OpenAiCompatibleAskAdapter(
        "groq",
        "https://api.groq.com/openai/v1/chat/completions",
        groqKey,
        groqModel,
        fetchFn,
      ),
    );
  }
  if (openrouterKey) {
    available.set(
      "openrouter",
      new OpenAiCompatibleAskAdapter(
        "openrouter",
        "https://openrouter.ai/api/v1/chat/completions",
        openrouterKey,
        openrouterModel,
        fetchFn,
      ),
    );
  }

  const defaultOrder: AskProviderName[] = ["gemini", "groq", "openrouter"];
  const orderedNames: AskProviderName[] =
    preferred === "gemini" || preferred === "groq" || preferred === "openrouter"
      ? [preferred, ...defaultOrder.filter((n) => n !== preferred)]
      : defaultOrder;

  const out: AskProviderAdapter[] = [];
  for (const name of orderedNames) {
    const adapter = available.get(name);
    if (adapter) out.push(adapter);
  }
  return out;
}

interface MatchContext {
  match: MatchRecord;
  cycle: number;
  balls: BallRecord[];
  innings1: DetailedScorecard;
  innings2: DetailedScorecard;
  fixture: FixtureRecord | null;
  tournament: TournamentRecord | null;
}

function getActiveInnings(ctx: MatchContext): DetailedScorecard {
  return ctx.innings2.legalBalls > 0 || ctx.balls.some((b) => b.innings === 2)
    ? ctx.innings2
    : ctx.innings1;
}

function computeTargetInfo(ctx: MatchContext): {
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
} {
  const hasInnings2 = ctx.innings2.legalBalls > 0 || ctx.balls.some((b) => b.innings === 2);
  if (!hasInnings2 && ctx.innings1.legalBalls === 0) {
    return { target: null, runsNeeded: null, ballsRemaining: null, requiredRunRate: null };
  }
  if (!hasInnings2) {
    return { target: null, runsNeeded: null, ballsRemaining: null, requiredRunRate: null };
  }
  const target = ctx.innings1.runs + 1;
  const maxLegalBalls = ctx.match.oversPerInnings * 6;
  const ballsRemaining = Math.max(0, maxLegalBalls - ctx.innings2.legalBalls);
  const runsNeeded = Math.max(0, target - ctx.innings2.runs);
  const requiredRunRate =
    ballsRemaining > 0 && runsNeeded > 0 ? computeRunRate(runsNeeded, ballsRemaining) : 0;
  return { target, runsNeeded, ballsRemaining, requiredRunRate };
}

function mergeBatters(innings1: DetailedScorecard, innings2: DetailedScorecard) {
  return [
    ...innings1.batters.map((b) => ({ ...b, innings: 1 as const })),
    ...innings2.batters.map((b) => ({ ...b, innings: 2 as const })),
  ];
}

function mergeBowlers(innings1: DetailedScorecard, innings2: DetailedScorecard) {
  return [
    ...innings1.bowlers.map((b) => ({ ...b, innings: 1 as const })),
    ...innings2.bowlers.map((b) => ({ ...b, innings: 2 as const })),
  ];
}

function buildMatchTools(ctx: MatchContext): MatchTool[] {
  const active = getActiveInnings(ctx);
  const targetInfo = computeTargetInfo(ctx);
  const tournamentMeta =
    ctx.fixture && ctx.tournament
      ? {
          seasonNumber: ctx.tournament.seasonNumber,
          round: ctx.fixture.round,
          resultSummary: ctx.fixture.resultSummary,
        }
      : null;

  return [
    {
      name: "get_scorecard",
      description:
        "Match score, overs, wickets, run rate, extras, target, required run rate, and season/round metadata.",
      parameters: { type: "object", properties: {} },
      run: () => ({
        title: ctx.match.title,
        cycle: ctx.cycle,
        status: ctx.cycle === ctx.match.cycle ? ctx.match.status : "completed",
        currentInnings: active.innings,
        runs: active.runs,
        wickets: active.wickets,
        overs: active.overs,
        runRate: active.runRate,
        extras: active.extras,
        innings1: {
          runs: ctx.innings1.runs,
          wickets: ctx.innings1.wickets,
          overs: ctx.innings1.overs,
          runRate: ctx.innings1.runRate,
        },
        innings2:
          ctx.innings2.legalBalls > 0 || ctx.balls.some((b) => b.innings === 2)
            ? {
                runs: ctx.innings2.runs,
                wickets: ctx.innings2.wickets,
                overs: ctx.innings2.overs,
                runRate: ctx.innings2.runRate,
              }
            : null,
        ...targetInfo,
        tournament: tournamentMeta,
      }),
      answer: (result) => {
        const s = result as {
          runs: number;
          wickets: number;
          overs: string;
          runRate: number;
          target: number | null;
          runsNeeded: number | null;
          requiredRunRate: number | null;
        };
        if (s.target !== null && s.runsNeeded !== null && s.requiredRunRate !== null) {
          return `Score is ${s.runs}/${s.wickets} in ${s.overs} overs (CRR ${s.runRate}). Target ${s.target}, need ${s.runsNeeded} runs (RRR ${s.requiredRunRate}).`;
        }
        return `First innings: ${s.runs}/${s.wickets} in ${s.overs} overs (RR ${s.runRate}). No target or required run rate yet.`;
      },
    },
    {
      name: "get_top_scorer",
      description: "The batter with the most runs in this match.",
      parameters: { type: "object", properties: {} },
      run: () => {
        const batters = mergeBatters(ctx.innings1, ctx.innings2);
        if (batters.length === 0) return { topScorer: null };
        const sorted = [...batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
        const top = sorted[0]!;
        return {
          name: top.name,
          innings: top.innings,
          runs: top.runs,
          balls: top.balls,
          fours: top.fours,
          sixes: top.sixes,
          strikeRate: top.strikeRate,
          out: top.out,
        };
      },
      answer: (result) => {
        if ((result as { topScorer?: null }).topScorer === null) {
          return "No batter has scored yet.";
        }
        const b = result as { name: string; runs: number; balls: number; fours: number; sixes: number };
        const ballWord = b.balls === 1 ? "ball" : "balls";
        const fourWord = b.fours === 1 ? "four" : "fours";
        const sixWord = b.sixes === 1 ? "six" : "sixes";
        return `${b.name} is the top scorer with ${b.runs} runs off ${b.balls} ${ballWord} (${b.fours} ${fourWord}, ${b.sixes} ${sixWord}).`;
      },
    },
    {
      name: "get_best_bowler",
      description: "The bowler with the most wickets (tie-broken by economy) in this match.",
      parameters: { type: "object", properties: {} },
      run: () => {
        const bowlers = mergeBowlers(ctx.innings1, ctx.innings2);
        if (bowlers.length === 0) return { bestBowler: null };
        const sorted = [...bowlers].sort(
          (a, b) => b.wickets - a.wickets || a.economy - b.economy || a.runs - b.runs,
        );
        const best = sorted[0]!;
        return {
          name: best.name,
          innings: best.innings,
          wickets: best.wickets,
          runs: best.runs,
          overs: best.overs,
          economy: best.economy,
        };
      },
      answer: (result) => {
        if ((result as { bestBowler?: null }).bestBowler === null) {
          return "No bowling figures recorded yet.";
        }
        const b = result as { name: string; wickets: number; runs: number; overs: string; economy: number };
        const wicketWord = b.wickets === 1 ? "wicket" : "wickets";
        return `${b.name} leads the bowling with ${b.wickets} ${wicketWord} for ${b.runs} runs in ${b.overs} overs (economy ${b.economy}).`;
      },
    },
    {
      name: "get_last_wicket",
      description: "Details of the most recent wicket that fell in this match.",
      parameters: { type: "object", properties: {} },
      run: () => {
        const wickets = ctx.balls.filter((b) => b.isWicket);
        const last = wickets[wickets.length - 1];
        if (!last) return { wicket: null };
        return {
          innings: last.innings,
          over: `${last.overNum}.${last.ballInOver}`,
          batterName: last.batterName,
          bowlerName: last.bowlerName,
          dismissalType: last.dismissalType ?? "out",
        };
      },
      answer: (result) => {
        if ((result as { wicket?: null }).wicket === null) {
          return "No wickets have fallen yet in this match.";
        }
        const w = result as {
          over: string;
          batterName: string;
          bowlerName: string;
          dismissalType: string;
        };
        return `Last wicket: ${w.batterName} (${w.dismissalType}) off ${w.bowlerName} at ${w.over}.`;
      },
    },
    {
      name: "get_recent_balls",
      description: "The most recent deliveries, oldest first.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "How many recent balls to return (1 to 10)." },
        },
        required: ["limit"],
      },
      run: (args) => {
        const raw = Number(args.limit);
        const limit = Number.isFinite(raw) ? Math.min(10, Math.max(1, Math.trunc(raw))) : 3;
        const recent = ctx.balls.slice(-limit).map((b) => ({
          seq: b.seq,
          innings: b.innings,
          over: `${b.overNum}.${b.ballInOver}`,
          batter: b.batterName,
          bowler: b.bowlerName,
          runsOffBat: b.runsOffBat,
          extrasType: b.extrasType,
          totalRuns: b.totalRuns,
          isWicket: b.isWicket,
          dismissalType: b.dismissalType,
        }));
        return { count: recent.length, balls: recent };
      },
      answer: (result) => {
        const { count, balls } = result as {
          count: number;
          balls: Array<Record<string, unknown>>;
        };
        if (count === 0 || balls.length === 0) return "No balls have been bowled yet.";
        const parts = balls.map((b) => {
          if (b.isWicket) return `${b.batter} out to ${b.bowler} (${b.totalRuns} runs)`;
          if (b.extrasType) return `${b.extrasType} from ${b.bowler} (${b.totalRuns} runs)`;
          return `${b.batter} scored ${b.totalRuns} off ${b.bowler}`;
        });
        const ballWord = count === 1 ? "ball" : "balls";
        return `Last ${count} ${ballWord}: ${parts.join("; ")}.`;
      },
    },
    {
      name: "get_over_summary",
      description: "Runs, wickets, legal balls, and extras in one specific over of the active innings.",
      parameters: {
        type: "object",
        properties: {
          over: { type: "integer", description: "Over number, starting at 1." },
        },
        required: ["over"],
      },
      run: (args) => {
        const over = Number(args.over);
        if (!Number.isFinite(over) || over < 1) throw new Error("Invalid over");
        const targetOver = Math.trunc(over);
        const zeroBased = targetOver - 1;
        const inningsBalls = ctx.balls.filter(
          (b) => b.innings === active.innings && b.overNum === zeroBased,
        );
        return {
          innings: active.innings,
          over: targetOver,
          runs: inningsBalls.reduce((sum, b) => sum + b.totalRuns, 0),
          wickets: inningsBalls.filter((b) => b.isWicket).length,
          legalBalls: inningsBalls.filter((b) => b.isLegal).length,
          extras: inningsBalls.reduce((sum, b) => sum + b.extrasRuns, 0),
          ballsCount: inningsBalls.length,
        };
      },
      answer: (result) => {
        const s = result as {
          over: number;
          runs: number;
          wickets: number;
          legalBalls: number;
          extras: number;
          ballsCount: number;
        };
        if (s.ballsCount === 0) return `No balls have been bowled in over ${s.over} yet.`;
        return `Over ${s.over}: ${s.runs} runs, ${s.wickets} wicket(s), ${s.legalBalls} legal balls, ${s.extras} extras.`;
      },
    },
    {
      name: "get_batsman_stats",
      description: "Runs, balls faced, fours, sixes, strike rate, and out status for one batter.",
      parameters: {
        type: "object",
        properties: {
          batsman: { type: "string", description: "Batter name as shown in the scorecard." },
        },
        required: ["batsman"],
      },
      run: (args) => {
        const batsman = typeof args.batsman === "string" ? args.batsman.trim() : "";
        if (!batsman) throw new Error("Invalid batsman");
        const lower = batsman.toLowerCase();
        const found = mergeBatters(ctx.innings1, ctx.innings2).find(
          (b) => b.name.toLowerCase() === lower || b.name.toLowerCase().includes(lower),
        );
        if (!found) return { found: false, batsman };
        return {
          found: true,
          name: found.name,
          innings: found.innings,
          runs: found.runs,
          balls: found.balls,
          fours: found.fours,
          sixes: found.sixes,
          strikeRate: found.strikeRate,
          out: found.out,
        };
      },
      answer: (result) => {
        const s = result as {
          found: boolean;
          name?: string;
          runs?: number;
          balls?: number;
          fours?: number;
          sixes?: number;
          strikeRate?: number;
        };
        if (!s.found) return "No balls are recorded for that batter.";
        return `${s.name} has ${s.runs} runs from ${s.balls} balls (${s.fours} fours, ${s.sixes} sixes, SR ${s.strikeRate}).`;
      },
    },
  ];
}

/** Deterministic intent matcher used when no AI keys exist or all providers fail. */
export function matchIntent(
  question: string,
  ctx: MatchContext,
): { tool: string; args: Record<string, unknown> } | null {
  const q = question.trim();
  if (!q) return null;

  const lower = q.toLowerCase();
  const batters = mergeBatters(ctx.innings1, ctx.innings2);
  let mentioned: string | null = null;
  for (const b of batters) {
    if (lower.includes(b.name.toLowerCase())) {
      mentioned = b.name;
      break;
    }
  }
  if (mentioned && !/top\s*scorer|highest\s*scor|most\s*runs|best\s*bat/i.test(q)) {
    return { tool: "get_batsman_stats", args: { batsman: mentioned } };
  }
  if (/top\s*scorer|highest\s*scor|most\s*runs|best\s*bat|leading\s*run/i.test(q)) {
    return { tool: "get_top_scorer", args: {} };
  }
  if (/best\s*bowl|most\s*wickets?|leading\s*wicket|top\s*bowl/i.test(q)) {
    return { tool: "get_best_bowler", args: {} };
  }
  if (/last\s*wicket|who\s*got\s*out|recent\s*wicket|previous\s*wicket/i.test(q)) {
    return { tool: "get_last_wicket", args: {} };
  }
  const overMatch = q.match(/\bover\s*(\d+)\b/i);
  if (overMatch && /summary|how many|runs|wickets|score/i.test(q)) {
    return { tool: "get_over_summary", args: { over: Number(overMatch[1]) } };
  }
  if (/recent|last\s+(\d+)?\s*balls?|previous\s+balls?/i.test(q)) {
    const n = q.match(/\blast\s+(\d+)\s+balls?/i);
    return { tool: "get_recent_balls", args: { limit: n ? Number(n[1]) : 3 } };
  }
  if (
    /\bscore|scorecard|run\s*rate|required\s*rate|\brrr\b|\bcrr\b|target|how\s+many\s+runs|wickets|overs\b/i.test(
      q,
    )
  ) {
    return { tool: "get_scorecard", args: {} };
  }
  return null;
}

function safeAnswer(tool: MatchTool, result: unknown): string | null {
  try {
    return tool.answer(result);
  } catch {
    return null;
  }
}

function deterministicFallback(
  question: string,
  matchId: string,
  ctx: MatchContext,
  tools: MatchTool[],
): AskResponse {
  const intent = matchIntent(question, ctx);
  if (!intent) {
    return { matchId, cycle: ctx.cycle, answer: REFUSAL, refused: true, source: "fallback" };
  }
  const tool = tools.find((t) => t.name === intent.tool);
  if (!tool) {
    return { matchId, cycle: ctx.cycle, answer: REFUSAL, refused: true, source: "fallback" };
  }
  let result: unknown;
  try {
    result = tool.run(intent.args);
  } catch {
    return { matchId, cycle: ctx.cycle, answer: REFUSAL, refused: true, source: "fallback" };
  }
  const text = safeAnswer(tool, result);
  if (!text || !answerIsGrounded(text, result)) {
    return { matchId, cycle: ctx.cycle, answer: REFUSAL, refused: true, source: "fallback" };
  }
  return {
    matchId,
    cycle: ctx.cycle,
    answer: text,
    refused: false,
    source: "fallback",
    tool: tool.name,
  };
}

export async function askMatch(
  matchId: string,
  question: string,
  store: MatchStore,
  options: AskMatchOptions = {},
): Promise<AskResponse | null> {
  const maxQuestionLength = options.maxQuestionLength ?? DEFAULT_ASK_MAX_QUESTION_LENGTH;
  const timeoutMs =
    options.timeoutMs ??
    parsePositiveInt(firstNonEmptyEnv("ASK_TIMEOUT_MS"), DEFAULT_ASK_TIMEOUT_MS);

  const match = await store.getMatch(matchId);
  if (!match) return null;

  const cycle = options.cycle ?? match.cycle;
  options.onActivity?.(matchId);

  const cleaned = question.trim();
  if (!cleaned || cleaned.length > maxQuestionLength) {
    return { matchId, cycle, answer: REFUSAL, refused: true, source: "fallback" };
  }

  // Always cycle-scoped — never call unbounded getBallsSince(matchId, 0).
  const balls = await store.getCycleBalls(matchId, cycle);
  if (balls.length === 0) {
    return {
      matchId,
      cycle,
      answer: "No stored deliveries are available for this match cycle.",
      refused: true,
      source: "fallback",
    };
  }

  let fixture: FixtureRecord | null = null;
  let tournament: TournamentRecord | null = null;
  try {
    fixture = await store.getFixtureByCycle(cycle);
    if (fixture) {
      tournament = await store.getTournamentById(fixture.tournamentId);
    }
  } catch {
    fixture = null;
    tournament = null;
  }

  const ctx: MatchContext = {
    match,
    cycle,
    balls,
    innings1: computeScorecard(balls, cycle, 1),
    innings2: computeScorecard(balls, cycle, 2),
    fixture,
    tournament,
  };
  const tools = buildMatchTools(ctx);
  const providers = options.providers ?? createAskProvidersFromEnv();

  if (providers.length === 0) {
    return deterministicFallback(cleaned, matchId, ctx, tools);
  }

  const deadline = Date.now() + timeoutMs;
  const remaining = (): number => Math.max(0, deadline - Date.now());
  const toolSchemas = tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }));

  // Step 1: Pick exactly one read-only tool, trying secondary providers on failure/429.
  let pick: ToolPick | null = null;
  for (const adapter of providers) {
    const left = remaining();
    if (left <= 0) break;
    pick = await adapter.pickTool({
      system: TOOL_SYSTEM,
      user: cleaned,
      tools: toolSchemas,
      timeoutMs: left,
    });
    if (pick !== null) break;
  }

  if (pick === null) {
    return deterministicFallback(cleaned, matchId, ctx, tools);
  }
  if (pick.kind !== "tool") {
    return {
      matchId,
      cycle,
      answer: REFUSAL,
      refused: true,
      source: "llm",
      provider: pick.provider,
    };
  }

  const tool = tools.find((t) => t.name === pick.name);
  if (!tool) {
    return { matchId, cycle, answer: REFUSAL, refused: true, source: "fallback" };
  }

  let result: unknown;
  try {
    result = tool.run(pick.args);
  } catch {
    return { matchId, cycle, answer: REFUSAL, refused: true, source: "fallback" };
  }

  // Step 2: Phrase answer strictly from tool result (preferring picking provider, then fallbacks).
  const orderedForAnswer = [
    ...providers.filter((p) => p.name === pick.provider),
    ...providers.filter((p) => p.name !== pick.provider),
  ];

  let aiText: string | null = null;
  let usedProvider: AskProviderName | undefined;
  for (const adapter of orderedForAnswer) {
    const left = remaining();
    if (left <= 0) break;
    const candidate = await adapter.generate({
      system: ANSWER_SYSTEM,
      user: JSON.stringify({ question: cleaned, data: result }),
      temperature: 0,
      maxTokens: 256,
      timeoutMs: left,
    });
    if (candidate !== null) {
      aiText = candidate;
      usedProvider = adapter.name;
      break;
    }
  }

  const cleanedAnswer = aiText ? aiText.trim().replace(/\s+/g, " ") : "";
  if (
    cleanedAnswer &&
    !/UNANSWERABLE/i.test(cleanedAnswer) &&
    cleanedAnswer.length <= DEFAULT_ASK_MAX_ANSWER_LENGTH &&
    answerIsGrounded(cleanedAnswer, result)
  ) {
    return {
      matchId,
      cycle,
      answer: cleanedAnswer,
      refused: false,
      source: "llm",
      provider: usedProvider,
      tool: tool.name,
    };
  }

  // Ungrounded, empty, timed out, or refused phrasing -> self-checked deterministic answer.
  const fallbackText = safeAnswer(tool, result);
  if (fallbackText && answerIsGrounded(fallbackText, result)) {
    return {
      matchId,
      cycle,
      answer: fallbackText,
      refused: false,
      source: "fallback",
      tool: tool.name,
    };
  }

  return { matchId, cycle, answer: REFUSAL, refused: true, source: "fallback" };
}

/** Bounded sliding-window per-IP rate limiter safe for Render Free (512 MB RAM). */
export function createAskRateLimiter(opts: {
  limit?: number;
  windowMs?: number;
  maxKeys?: number;
} = {}) {
  const limit = Math.max(1, opts.limit ?? DEFAULT_ASK_RATE_LIMIT_PER_MIN);
  const windowMs = Math.max(1000, opts.windowMs ?? 60_000);
  const maxKeys = Math.max(1, opts.maxKeys ?? DEFAULT_RATE_LIMIT_MAX_KEYS);
  const buckets = new Map<string, number[]>();

  const sweep = (now: number): void => {
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, fresh);
      }
    }
  };

  return (ip: string, now = Date.now()): boolean => {
    const key = ip || "unknown";
    const cutoff = now - windowMs;
    const existing = (buckets.get(key) ?? []).filter((t) => t > cutoff);

    if (existing.length >= limit) {
      buckets.set(key, existing);
      return false;
    }

    if (!buckets.has(key) && buckets.size >= maxKeys) {
      sweep(now);
      if (buckets.size >= maxKeys) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
    }

    existing.push(now);
    buckets.set(key, existing);
    return true;
  };
}

export function createAiRouter(config: AiRouterConfig): Router {
  const router = Router();
  const maxQuestionLength = config.maxQuestionLength ?? DEFAULT_ASK_MAX_QUESTION_LENGTH;
  const allowRequest = createAskRateLimiter({
    limit:
      config.rateLimitPerMin ??
      parsePositiveInt(
        firstNonEmptyEnv("ASK_RATE_LIMIT_PER_MIN"),
        DEFAULT_ASK_RATE_LIMIT_PER_MIN,
      ),
    windowMs: config.rateLimitWindowMs ?? 60_000,
    maxKeys: config.rateLimitMaxKeys ?? DEFAULT_RATE_LIMIT_MAX_KEYS,
  });

  const optionalAuthMiddleware: RequestHandler =
    config.optionalAuth ?? ((_req, _res, next) => next());

  // Endpoint: POST /api/matches/:id/ask
  router.post("/:id/ask", optionalAuthMiddleware, async (req: AuthenticatedRequest, res) => {
    const clientIp =
      typeof req.ip === "string" && req.ip.trim() ? req.ip.trim() : "unknown";
    if (!allowRequest(clientIp)) {
      res.status(429).json({ error: "Rate limit exceeded. Please wait before asking again." });
      return;
    }

    const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const matchId = typeof rawId === "string" ? rawId.trim() : "";
    if (!matchId) {
      res.status(400).json({ error: "Match ID is required." });
      return;
    }

    const body = (req.body ?? {}) as { question?: unknown; cycle?: unknown };
    if (typeof body.question !== "string") {
      res.status(400).json({ error: "question must be a non-empty string." });
      return;
    }
    const question = body.question.trim();
    if (!question || question.length > maxQuestionLength) {
      res.status(400).json({
        error: `question must be between 1 and ${maxQuestionLength} characters.`,
      });
      return;
    }

    let cycle: number | undefined;
    if (body.cycle !== undefined) {
      if (
        typeof body.cycle !== "number" ||
        !Number.isInteger(body.cycle) ||
        body.cycle <= 0
      ) {
        res.status(400).json({ error: "cycle must be a positive integer." });
        return;
      }
      cycle = body.cycle;
    }

    try {
      if (config.moderationService) {
        const modResult = await config.moderationService.moderateText(question);
        if (modResult.decision === "block") {
          const match = await config.store.getMatch(matchId);
          const userId = req.user?.sub ?? null;
          let strikeCount: number | undefined;
          if (config.chatStore) {
            await config.chatStore.recordModerationEvent({
              matchId,
              tournamentId: match?.tournamentId ?? null,
              cycle: cycle ?? match?.cycle ?? null,
              userId,
              userName: req.user?.name ?? null,
              surface: "ask_ai",
              messageText: question,
              category: modResult.category,
              reason: modResult.reason,
              source: modResult.source,
              model: modResult.model ?? null,
              confidence: modResult.confidence ?? null,
            });
            if (userId) {
              strikeCount = await config.chatStore.countUserStrikes(userId);
            }
          }
          res.status(422).json({
            error: "Question blocked by moderation",
            category: modResult.category,
            reason: modResult.reason,
            source: modResult.source,
            ...(modResult.model ? { model: modResult.model } : {}),
            ...(strikeCount !== undefined
              ? {
                  strikeCount,
                  warning: `Repeated violations (over ${REPEAT_OFFENDER_THRESHOLD}) may result in account suspension.`,
                }
              : {}),
          });
          return;
        }
      }

      const response = await askMatch(matchId, question, config.store, {
        cycle,
        providers: config.providers,
        timeoutMs: config.timeoutMs,
        maxQuestionLength,
        onActivity: config.onActivity,
      });
      if (!response) {
        res.status(404).json({ error: `Match not found: ${matchId}` });
        return;
      }
      res.json(response);
    } catch (err) {
      console.error("POST /api/matches/:id/ask error:", err);
      res.status(500).json({ error: "Failed to answer match question." });
    }
  });

  return router;
}
