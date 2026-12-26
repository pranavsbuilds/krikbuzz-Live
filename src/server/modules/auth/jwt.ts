import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

export type UserRole = "fan" | "admin";

export interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  isRootAdmin: boolean;
  iat: number;
  exp: number;
}

export interface SignTokenInput {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  isRootAdmin?: boolean;
  expiresInSeconds?: number;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + "=".repeat(padLen), "base64");
}

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.trim().length === 0) {
    throw new Error("JWT_SECRET is not configured");
  }
  return secret;
}

function hmacSha256(data: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(data).digest();
}

export function signJwt(
  input: SignTokenInput,
  secret: string = getJwtSecret(),
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const exp = now + (input.expiresInSeconds ?? 60 * 60 * 24);
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: input.sub,
      email: input.email,
      name: input.name,
      role: input.role,
      isRootAdmin: Boolean(input.isRootAdmin),
      iat: now,
      exp,
    } satisfies JwtPayload),
  );

  const signingInput = `${header}.${payload}`;
  const signature = base64UrlEncode(hmacSha256(signingInput, secret));
  return `${signingInput}.${signature}`;
}

export function verifyJwt(
  token: string,
  secret: string = getJwtSecret(),
): JwtPayload {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed JWT");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) {
    throw new Error("Malformed JWT");
  }

  let header: { alg?: string; typ?: string };
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString("utf8"));
  } catch {
    throw new Error("Invalid JWT header");
  }
  if (header.alg !== "HS256") {
    throw new Error("Unsupported JWT algorithm");
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = hmacSha256(signingInput, secret);
  const actualSig = base64UrlDecode(sigB64);

  if (
    expectedSig.length !== actualSig.length ||
    !timingSafeEqual(expectedSig, actualSig)
  ) {
    throw new Error("Invalid JWT signature");
  }

  let payload: JwtPayload;
  try {
    payload = JSON.parse(base64UrlDecode(payloadB64).toString("utf8"));
  } catch {
    throw new Error("Invalid JWT payload");
  }

  if (
    !payload ||
    typeof payload.sub !== "string" ||
    typeof payload.email !== "string" ||
    typeof payload.name !== "string" ||
    (payload.role !== "fan" && payload.role !== "admin") ||
    (payload.isRootAdmin !== undefined && typeof payload.isRootAdmin !== "boolean") ||
    typeof payload.exp !== "number"
  ) {
    throw new Error("Invalid JWT claims");
  }

  const now = Math.floor(Date.now() / 1000);
  if (payload.exp <= now) {
    throw new Error("JWT expired");
  }

  return {
    ...payload,
    isRootAdmin: Boolean(payload.isRootAdmin),
  };
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, hexHash] = parts;
  const expected = Buffer.from(hexHash, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
