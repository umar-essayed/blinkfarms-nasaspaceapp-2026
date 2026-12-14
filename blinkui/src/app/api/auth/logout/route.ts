import { NextResponse } from 'next/server';
import { clearSessionCookies, destroySession, requireSession } from '@/lib/server/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  await destroySession(request);
  const response = NextResponse.json({ success: true });
  for (const cookie of clearSessionCookies(request)) response.headers.append('Set-Cookie', cookie);
  return response;
}
