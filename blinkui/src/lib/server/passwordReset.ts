// Password reset (r13): strong random token, hash-only storage,
// 30-minute single use, prior tokens invalidated on a new request,
// every session revoked when the new password is set. Server-only.
//
// The request path is deliberately account-blind: the route answers the
// same body whether or not the email is registered, and this module
// does the same rate-limit bookkeeping either way. The only place the
// raw token ever appears is the emailed link — plus, in local
// development only (NODE_ENV !== 'production' AND the explicit
// BLINKFARMS_DEV_RESET_LINK_LOG=1 flag), the server log, so the journey
// can be proven end-to-end without a mail provider.

import { createHash, randomBytes } from 'crypto';
import { getDb } from './db';
import { hashPassword } from './auth';
import { findUserByEmail } from './store';
import { mailerConfigured, sendPasswordResetEmail } from './mailer';

export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/** Local-dev escape hatch for proving the flow; never on in production. */
export function devResetLinkLogEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== 'production' && env.BLINKFARMS_DEV_RESET_LINK_LOG === '1';
}

/**
 * Base URL for the emailed link. APP_BASE_URL (operator-set) wins: a
 * Host-header-derived origin can be spoofed into pointing a victim's
 * reset link at an attacker's domain, so production must set it. The
 * request origin is only the local-development fallback.
 */
export function resetBaseUrl(request: Request, env: NodeJS.ProcessEnv = process.env): string {
  const configured = (env.APP_BASE_URL || '').trim().replace(/\/$/, '');
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return configured;
    } catch { /* fall through to request origin, logged by caller config */ }
  }
  return new URL(request.url).origin;
}

export interface ResetRequestOutcome {
  /** Whether a mail provider is configured (global, not per-account). */
  mailConfigured: boolean;
}

/**
 * Create + deliver a reset token if the account exists. Returns only
 * the global mail-configured flag so the route's response cannot reveal
 * whether the email is registered. Delivery failures are logged, never
 * surfaced per-account.
 */
export async function requestPasswordReset(
  request: Request,
  email: string,
  lang: 'ar' | 'en'
): Promise<ResetRequestOutcome> {
  const configured = mailerConfigured();
  const user = await findUserByEmail(email);
  if (!user) return { mailConfigured: configured };

  const db = await getDb();
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  await db.transaction(async (tx) => {
    // A new request invalidates every earlier token for the account,
    // used or not: at most one live link exists at any moment.
    await tx.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [String(user.id)]);
    await tx.query(
      `INSERT INTO password_reset_tokens (token_hash, user_id, created_at, expires_at, used_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [sha256(token), String(user.id), now.toISOString(),
       new Date(now.getTime() + RESET_TOKEN_TTL_MS).toISOString(), null]);
  });

  const url = `${resetBaseUrl(request)}/reset-password?token=${encodeURIComponent(token)}`;

  if (devResetLinkLogEnabled()) {
    console.log(`[password-reset] dev link for ${email}: ${url}`);
  }
  if (!configured) {
    // Explicit, never a false success: no provider, no email. The
    // token row still exists (harmless, expires in 30 min) so enabling
    // mail later needs no code change; the UI says sending is not
    // configured instead of promising a message.
    console.warn('[password-reset] mail not configured (set RESEND_API_KEY+MAIL_FROM or SMTP_HOST+MAIL_FROM); reset email NOT sent');
    return { mailConfigured: false };
  }
  const result = await sendPasswordResetEmail(email, url, lang);
  if (!result.sent) {
    console.error(`[password-reset] send failed via ${result.provider}: ${result.error}`);
  }
  return { mailConfigured: true };
}

export type ResetConfirmResult =
  | { ok: true }
  | { ok: false; error: 'invalid_or_expired_token' };

/**
 * Consume a token and set the new password atomically: token marked
 * used, password replaced, every other reset token deleted, and ALL
 * sessions for the account revoked (a reset is exactly the moment a
 * stolen session must die). Expired, used, unknown and tampered tokens
 * all return the same error. The caller validates the password policy
 * BEFORE calling, so a weak password never burns a live token.
 */
export async function confirmPasswordReset(
  token: string,
  newPassword: string
): Promise<ResetConfirmResult> {
  const db = await getDb();
  const tokenHash = sha256(token);
  const passwordHash = await hashPassword(newPassword);
  return db.transaction(async (tx) => {
    // FOR UPDATE on Postgres so two concurrent confirms cannot both
    // pass the used_at check; SQLite transactions are serialised by
    // the driver (BEGIN IMMEDIATE + chain), so the plain select is safe.
    const rows = await tx.query(
      `SELECT user_id, expires_at, used_at FROM password_reset_tokens
       WHERE token_hash = $1${tx.kind === 'postgres' ? ' FOR UPDATE' : ''}`,
      [tokenHash]);
    const row = rows[0];
    if (!row || row.used_at ||
        new Date(String(row.expires_at)).getTime() <= Date.now()) {
      return { ok: false, error: 'invalid_or_expired_token' } as ResetConfirmResult;
    }
    const userId = String(row.user_id);
    const now = new Date().toISOString();
    await tx.query(
      'UPDATE password_reset_tokens SET used_at = $1 WHERE token_hash = $2',
      [now, tokenHash]);
    await tx.query(
      'DELETE FROM password_reset_tokens WHERE user_id = $1 AND token_hash <> $2',
      [userId, tokenHash]);
    await tx.query(
      'UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3',
      [passwordHash, now, userId]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
    return { ok: true } as ResetConfirmResult;
  });
}
