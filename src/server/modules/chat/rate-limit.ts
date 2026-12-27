import { IpRateLimiter, type RateLimitResult } from "../auth/service.js";

export const DEFAULT_CHAT_RATE_LIMIT = 5;
export const DEFAULT_CHAT_WINDOW_MS = 10_000;
export const DEFAULT_DUPLICATE_LIMIT = 3;
export const DEFAULT_CHAT_MAX_KEYS = 5_000;

export function normalizeChatTextForMatch(text: string): string {
  return text
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Reuses the bounded sliding-window IpRateLimiter for:
 * 1) Per-(userId, matchId) rate limiting (5 msgs / 10s by default -> HTTP 429)
 * 2) Duplicate-message flood detection (3 identical msgs / 10s -> Stage 1 block)
 */
export class ChatRateLimiter {
  private readonly messageLimiter: IpRateLimiter;
  private readonly duplicateLimiter: IpRateLimiter;

  constructor(options?: {
    maxMessages?: number;
    windowMs?: number;
    duplicateMax?: number;
    maxKeys?: number;
  }) {
    const windowMs = options?.windowMs ?? DEFAULT_CHAT_WINDOW_MS;
    const maxKeys = options?.maxKeys ?? DEFAULT_CHAT_MAX_KEYS;
    this.messageLimiter = new IpRateLimiter({
      maxRequests: options?.maxMessages ?? DEFAULT_CHAT_RATE_LIMIT,
      windowMs,
      maxKeys,
    });
    // Allow (duplicateMax - 1) identical messages in window; the Nth triggers flood block
    const dupAllowed = Math.max(1, (options?.duplicateMax ?? DEFAULT_DUPLICATE_LIMIT) - 1);
    this.duplicateLimiter = new IpRateLimiter({
      maxRequests: dupAllowed,
      windowMs,
      maxKeys,
    });
  }

  consume(
    userId: string,
    matchId: string,
    nowMs: number = Date.now(),
  ): RateLimitResult {
    return this.messageLimiter.consume(`${userId}:${matchId}`, nowMs);
  }

  /**
   * Returns true if the same normalized text has reached the duplicate flood threshold
   * (e.g., 3rd identical send within 10s by the same user in the same match).
   */
  isDuplicateFlood(
    userId: string,
    matchId: string,
    text: string,
    nowMs: number = Date.now(),
  ): boolean {
    const norm = normalizeChatTextForMatch(text);
    if (!norm) return false;
    const result = this.duplicateLimiter.consume(
      `${userId}:${matchId}:${norm}`,
      nowMs,
    );
    return !result.allowed;
  }
}
