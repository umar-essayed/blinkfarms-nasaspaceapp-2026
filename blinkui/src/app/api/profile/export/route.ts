// Export everything the server holds for this account as JSON.
// Owner-scoped by session; no hashes, tokens, or other accounts' data.
import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/server/auth';
import { exportAccountData } from '@/lib/server/profileStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  const data = await exportAccountData(guard.session.user.id);
  if (!data) {
    return NextResponse.json({ success: false, error: 'account_not_found' }, { status: 404 });
  }
  const stamp = data.exportedAt.slice(0, 10);
  return new NextResponse(JSON.stringify(data, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="blinkfarms-export-${stamp}.json"`,
      'Cache-Control': 'no-store',
    },
  });
}
