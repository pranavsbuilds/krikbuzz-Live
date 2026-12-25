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
}

export function getPasswordStrengthInfo(password: string): PasswordStrengthInfo {
  if (!password) {
    return { score: 0, label: "", color: "var(--border)" };
  }
  if (
    password.length >= 12 &&
    /[A-Z]/.test(password) &&
    /\d/.test(password) &&
    /[^A-Za-z0-9]/.test(password)
  ) {
    return { score: 4, label: "Strong", color: "#22c55e" };
  }
  if (
    password.length >= 10 &&
    /[A-Z]/.test(password) &&
    /\d/.test(password)
  ) {
    return { score: 3, label: "Good", color: "#4ade80" };
  }
  if (
    password.length >= MIN_PASSWORD_LENGTH &&
    /[A-Za-z]/.test(password) &&
    /\d/.test(password)
  ) {
    return { score: 2, label: "Fair", color: "#facc15" };
  }
  return { score: 1, label: "Weak", color: "#ef4444" };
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
  if (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//") &&
    !trimmed.startsWith("/\\")
  ) {
    return trimmed;
  }
  return fallback;
}
