// ==============================================================================
// BlinkFarms — Google Sign-In verification (server-side)
//
// The client sends ONLY the Google ID-token credential. Identity is taken
// exclusively from claims of a token whose RS256 signature verifies against
// Google's JWKS and whose iss/aud/exp/email_verified claims check out.
// Any `user` object in the request body is ignored — it is never trusted.
//
// If no Google client id is configured the endpoint is disabled (503);
// it never fabricates a successful login.
//
// A signed httpOnly session cookie is issued only when AUTH_SESSION_SECRET
// (>= 32 chars) is configured. Without it the verified profile is returned
// for display purposes and `sessionIssued` is false; a localStorage copy of
// the profile is NOT a trust gate and must not authorize sensitive data.
// ==============================================================================

import { createHmac, createPublicKey, verify as cryptoVerify } from 'crypto';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const VALID_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const MAX_CREDENTIAL_LENGTH = 8192;
const SESSION_COOKIE = 'blinkfarms_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

interface GoogleClaims {
  iss?: string;
  aud?: string;
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
  exp?: number;
  iat?: number;
}

interface Jwk {
  kid?: string;
  kty?: string;
  n?: string;
  e?: string;
}

let jwksCache: { keys: Jwk[]; expiresAt: number } | null = null;

async function fetchGoogleJwks(forceRefresh = false): Promise<Jwk[]> {
  if (!forceRefresh && jwksCache && jwksCache.expiresAt > Date.now()) {
    return jwksCache.keys;
  }
  const res = await fetch(GOOGLE_JWKS_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(5000),
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Google JWKS fetch failed: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { keys?: Jwk[] };
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new Error('Google JWKS response contained no keys');
  }
  // Respect Cache-Control max-age when present, bounded to [60s, 24h].
  let maxAgeMs = 60 * 60 * 1000;
  const match = (res.headers.get('cache-control') || '').match(/max-age=(\d+)/);
  if (match) {
    maxAgeMs = Math.min(Math.max(parseInt(match[1], 10) * 1000, 60_000), 24 * 60 * 60 * 1000);
  }
  jwksCache = { keys: body.keys, expiresAt: Date.now() + maxAgeMs };
  return body.keys;
}

function base64UrlDecode(segment: string): Buffer {
  return Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function parseJsonSegment(segment: string): Record<string, unknown> {
  const parsed = JSON.parse(base64UrlDecode(segment).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('JWT segment is not a JSON object');
  }
  return parsed as Record<string, unknown>;
}

async function verifyGoogleIdToken(credential: string, clientId: string): Promise<GoogleClaims> {
  const parts = credential.split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT');
  const [headerSeg, payloadSeg, signatureSeg] = parts;

  const header = parseJsonSegment(headerSeg);
  if (header.alg !== 'RS256') throw new Error(`Unexpected JWT alg: ${String(header.alg)}`);
  if (typeof header.kid !== 'string' || !header.kid) throw new Error('JWT header has no kid');

  const claims = parseJsonSegment(payloadSeg) as GoogleClaims;

  let keys = await fetchGoogleJwks();
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    // Key rotation: refresh once before giving up.
    keys = await fetchGoogleJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk || jwk.kty !== 'RSA' || !jwk.n || !jwk.e) {
    throw new Error('No matching Google signing key');
  }

  const publicKey = createPublicKey({
    key: { kty: 'RSA', n: jwk.n, e: jwk.e },
    format: 'jwk',
  });
  const signatureValid = cryptoVerify(
    'RSA-SHA256',
    Buffer.from(`${headerSeg}.${payloadSeg}`, 'utf8'),
    publicKey,
    base64UrlDecode(signatureSeg)
  );
  if (!signatureValid) throw new Error('JWT signature verification failed');

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!claims.iss || !VALID_ISSUERS.has(claims.iss)) throw new Error('Invalid JWT issuer');
  if (claims.aud !== clientId) throw new Error('Invalid JWT audience');
  if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds) {
    throw new Error('JWT is expired or has no exp');
  }
  if (typeof claims.iat === 'number' && claims.iat > nowSeconds + 300) {
    throw new Error('JWT iat is in the future');
  }
  if (!claims.sub) throw new Error('JWT has no sub');
  if (!claims.email) throw new Error('JWT has no email');
  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    throw new Error('Google email is not verified');
  }
  return claims;
}

function issueSessionCookie(user: { id: string; email: string }): string | null {
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      provider: 'google',
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
    }),
    'utf8'
  ).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${payload}.${signature}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure}`;
}

export async function POST(request: Request) {
  const clientId = process.env.GOOGLE_CLIENT_ID || process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  if (!clientId) {
    return NextResponse.json(
      {
        success: false,
        error: 'google_auth_not_configured',
        message:
          'Google sign-in is disabled: set GOOGLE_CLIENT_ID (and NEXT_PUBLIC_GOOGLE_CLIENT_ID to the same value).',
      },
      { status: 503 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'invalid_json' }, { status: 400 });
  }

  const credential =
    body && typeof body === 'object' ? (body as Record<string, unknown>).credential : undefined;
  if (typeof credential !== 'string' || !credential || credential.length > MAX_CREDENTIAL_LENGTH) {
    return NextResponse.json(
      {
        success: false,
        error: 'missing_credential',
        message: 'A Google ID token credential is required.',
      },
      { status: 400 }
    );
  }

  let claims: GoogleClaims;
  try {
    claims = await verifyGoogleIdToken(credential, clientId);
  } catch (error) {
    console.warn(
      'Google ID token verification failed:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return NextResponse.json(
      {
        success: false,
        error: 'invalid_credential',
        message: 'Google credential could not be verified.',
      },
      { status: 401 }
    );
  }

  const user = {
    id: `google_${claims.sub}`,
    name: claims.name || claims.email!.split('@')[0],
    email: claims.email!,
    avatar: claims.picture || undefined,
    role: 'farmer' as const,
    authProvider: 'google' as const,
  };

  const cookie = issueSessionCookie(user);
  const response = NextResponse.json({
    success: true,
    user,
    sessionIssued: Boolean(cookie),
    message: 'Authenticated successfully with Google OAuth',
  });
  if (cookie) response.headers.set('Set-Cookie', cookie);
  return response;
}
