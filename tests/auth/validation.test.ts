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

  it("scores password strength consistently for the live meter", () => {
    expect(getPasswordStrengthInfo("").score).toBe(0);
    expect(getPasswordStrengthInfo("weak").score).toBe(1);
    expect(getPasswordStrengthInfo("cricket1").score).toBe(2);
    expect(getPasswordStrengthInfo("Cricket123").score).toBe(3);
    expect(getPasswordStrengthInfo("Cricket!2026").score).toBe(4);
  });

  it("prevents open redirects via sanitizeRedirect", () => {
    expect(sanitizeRedirect("/admin")).toBe("/admin");
    expect(sanitizeRedirect("/?tab=predict")).toBe("/?tab=predict");
    expect(sanitizeRedirect("//evil.com")).toBe("/");
    expect(sanitizeRedirect("/\\evil.com")).toBe("/");
    expect(sanitizeRedirect("https://evil.com")).toBe("/");
    expect(sanitizeRedirect(null, "/admin")).toBe("/admin");
    expect(sanitizeRedirect("", "/login")).toBe("/login");
  });
});
