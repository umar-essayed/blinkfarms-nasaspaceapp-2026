import { NextResponse } from 'next/server';
import { databaseKind } from '@/lib/server/db';
import { getSession, publicUser } from '@/lib/server/auth';
import { listFields } from '@/lib/server/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const session = await getSession(request);
  if (!session) {
    return NextResponse.json({ success: false, error: 'authentication_required' }, { status: 401 });
  }
  const fields = await listFields(session.user.id);
  return NextResponse.json({
    success: true,
    user: publicUser(session.user),
    fields,
    database: databaseKind(),
  });
}
