// Session-state repair (r12-states).
//
// The httpOnly session cookie is the only proof of authentication; the
// localStorage profile is display data. A valid cookie with an empty
// localStorage (new device, cleared site data, deep link) used to bounce
// app pages to /login, which saw the valid session and bounced to '/',
// dropping the deep link and never restoring the display profile — the
// user was locked out of the app despite holding a live session.
//
// restoreSessionProfile() asks the server (/api/auth/me) and, only on a
// confirmed 200, rewrites the display profile so the existing gates pass.
// It never invents a session: 401 means signed out, a network failure
// means "unknown" (callers must not claim the session expired).

import { accountApi, type AccountUser } from './accountClient';
import { FLOW_KEYS, type AuthProfile } from './flow';

export type SessionRestore =
  | { kind: 'restored'; user: AccountUser }
  | { kind: 'signed-out' }
  | { kind: 'unknown' }; // offline / server error: say nothing false

export async function restoreSessionProfile(): Promise<SessionRestore> {
  try {
    const { status, data } = await accountApi.me();
    if (status === 200 && data.user) {
      try {
        localStorage.setItem(
          FLOW_KEYS.authUser,
          JSON.stringify({
            ...data.user,
            authProvider: data.user.authProvider || 'password',
          } satisfies AuthProfile & AccountUser)
        );
      } catch {
        /* storage unavailable: the cookie still authenticates API calls */
      }
      return { kind: 'restored', user: data.user };
    }
    if (status === 401) return { kind: 'signed-out' };
    return { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

export { safeNextPath } from './safeNext';
