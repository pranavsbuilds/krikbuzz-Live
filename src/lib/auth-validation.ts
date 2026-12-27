export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

export interface PasswordValidationResult {
  valid: boolean;
  message: string;
}

/**
 * Shared client & server password complexity validator:
 * - 8 to 128 characters
 * - At least one ASCII letter
 * - At least one numeric digit
 */
export function validatePasswordStrength(
  password: string,
): PasswordValidationResult {
  if (!password) {
    return { valid: false, message: "Password is required." };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      message: `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.`,
    };
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (!/[A-Za-z]/.test(password)) {
    return {
      valid: false,
      message: "Password must contain at least one letter.",
    };
  }
  if (!/\d/.test(password)) {
    return {
      valid: false,
      message: "Password must contain at least one number.",
    };
  }
  return { valid: true, message: "" };
}

export interface PasswordStrengthInfo {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  color: string;
  suggestions: string[];
}

export function getPasswordStrengthInfo(password: string): PasswordStrengthInfo {
  if (!password) {
    return { score: 0, label: "", color: "var(--track-bg)", suggestions: [] };
  }

  const suggestions: string[] = [];
  if (password.length < MIN_PASSWORD_LENGTH) {
    suggestions.push(`Use ${MIN_PASSWORD_LENGTH}+ characters`);
  }
  if (!/[A-Za-z]/.test(password)) {
    suggestions.push("Add a letter");
  }
  if (!/\d/.test(password)) {
    suggestions.push("Add a number");
  }
  if (!/[A-Z]/.test(password)) {
    suggestions.push("Add an uppercase letter");
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    suggestions.push("Add a symbol");
  }

  if (
    password.length >= 12 &&
    /[A-Z]/.test(password) &&
    /\d/.test(password) &&
    /[^A-Za-z0-9]/.test(password)
  ) {
    return { score: 4, label: "Strong", color: "#22c55e", suggestions: [] };
  }
  if (
    password.length >= 10 &&
    /[A-Z]/.test(password) &&
    /\d/.test(password)
  ) {
    return { score: 3, label: "Good", color: "#4ade80", suggestions };
  }
  if (
    password.length >= MIN_PASSWORD_LENGTH &&
    /[A-Za-z]/.test(password) &&
    /\d/.test(password)
  ) {
    return { score: 2, label: "Fair", color: "#facc15", suggestions };
  }
  return { score: 1, label: "Weak", color: "#ef4444", suggestions };
}

/**
 * Ensures a post-auth redirect target is a safe internal relative path.
 * Rejects protocol-relative URLs (//), backslashes (/\), and absolute URLs.
 */
export function sanitizeRedirect(
  raw: string | null | undefined,
  fallback = "/",
): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  // Reject ASCII control chars (tabs/newlines/nulls) and backslashes that routers/URL parsers strip or normalize
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return fallback;
    }
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  return fallback;
}
