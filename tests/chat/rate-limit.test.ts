import { describe, expect, it } from "vitest";
import { ChatRateLimiter } from "../../src/server/modules/chat/rate-limit.js";

describe("M2: ChatRateLimiter", () => {
  it("allows 5 messages per 10s, blocks the 6th with retryAfterSeconds, and isolates users/matches", () => {
    const limiter = new ChatRateLimiter({ maxMessages: 5, windowMs: 10_000 });
    const t0 = 1_000_000;

    for (let i = 0; i < 5; i += 1) {
      const res = limiter.consume("u1", "demo", t0 + i * 500);
      expect(res.allowed).toBe(true);
    }

    const blocked = limiter.consume("u1", "demo", t0 + 3_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Different user & different match are unaffected
    expect(limiter.consume("u2", "demo", t0 + 3_000).allowed).toBe(true);
    expect(limiter.consume("u1", "other", t0 + 3_000).allowed).toBe(true);

    // After window expiry, user can post again
    expect(limiter.consume("u1", "demo", t0 + 10_001).allowed).toBe(true);
  });

  it("flags 3rd identical normalized message within 10s as duplicate flood", () => {
    const limiter = new ChatRateLimiter({ duplicateMax: 3, windowMs: 10_000 });
    const t0 = 2_000_000;

    expect(limiter.isDuplicateFlood("u1", "demo", "Go CSK!", t0)).toBe(false);
    expect(limiter.isDuplicateFlood("u1", "demo", "  go   csk! ", t0 + 1_000)).toBe(false);
    expect(limiter.isDuplicateFlood("u1", "demo", "GO CSK!", t0 + 2_000)).toBe(true);
    // Different user sending the same cheer is not flagged
    expect(limiter.isDuplicateFlood("u2", "demo", "Go CSK!", t0 + 2_000)).toBe(false);
    // After window expires, allowed again
    expect(limiter.isDuplicateFlood("u1", "demo", "Go CSK!", t0 + 12_001)).toBe(false);
  });
});
