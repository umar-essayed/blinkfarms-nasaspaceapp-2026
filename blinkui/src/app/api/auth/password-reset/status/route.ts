// Whether reset email can be sent at all, so the request page can say
// so explicitly up front instead of promising a message that cannot
// arrive. Global server configuration only — nothing per-account.
import { NextResponse } from 'next/server';
import { mailerConfigured } from '@/lib/server/mailer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({ success: true, mailConfigured: mailerConfigured() });
}
