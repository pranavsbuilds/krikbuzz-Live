import { describe, expect, it } from "vitest";
import {
  getPasswordStrengthInfo,
  sanitizeRedirect,
  validatePasswordStrength,
} from "../../src/lib/auth-validation.js";

describe("auth-validation guardrails", () => {
  it("enforces password length (8-128), letter, and number complexity", () => {
    expect(validatePasswordStrength("").valid).toBe(false);
    expect(validatePasswordStrength("abc123").valid).toBe(false);
    expect(validatePasswordStrength("abcdefgh").valid).toBe(false);
    expect(validatePasswordStrength("12345678").valid).toBe(false);
    expect(validatePasswordStrength(`a1${"x".repeat(127)}`).valid).toBe(false);

    expect(validatePasswordStrength("cricket1").valid).toBe(true);
    expect(validatePasswordStrength("Cricket!2026").valid).toBe(true);
  });

  it("scores password strength and returns dynamic improvement suggestions", () => {
    expect(getPasswordStrengthInfo("").score).toBe(0);
    expect(getPasswordStrengthInfo("").suggestions).toEqual([]);

    const weak = getPasswordStrengthInfo("weak");
    expect(weak.score).toBe(1);
    expect(weak.suggestions).toContain("Use 8+ characters");
    expect(weak.suggestions).toContain("Add a number");
    expect(weak.suggestions).toContain("Add an uppercase letter");

    const fair = getPasswordStrengthInfo("cricket1");
    expect(fair.score).toBe(2);
    expect(fair.suggestions).toEqual(["Add an uppercase letter", "Add a symbol"]);

    const good = getPasswordStrengthInfo("Cricket123");
    expect(good.score).toBe(3);
    expect(good.suggestions).toEqual(["Add a symbol"]);

    const strong = getPasswordStrengthInfo("Cricket!2026");
    expect(strong.score).toBe(4);
    expect(strong.suggestions).toEqual([]);
  });

  it("prevents open redirects via sanitizeRedirect", () => {
    expect(sanitizeRedirect("/admin")).toBe("/admin");
    expect(sanitizeRedirect("/?tab=predict")).toBe("/?tab=predict");
    expect(sanitizeRedirect("//evil.com")).toBe("/");
    expect(sanitizeRedirect("/\\evil.com")).toBe("/");
    expect(sanitizeRedirect("/\t/attacker.example")).toBe("/");
    expect(sanitizeRedirect("/\n/attacker.example")).toBe("/");
    expect(sanitizeRedirect("https://evil.com")).toBe("/");
    expect(sanitizeRedirect(null, "/admin")).toBe("/admin");
    expect(sanitizeRedirect("", "/login")).toBe("/login");
  });
});
