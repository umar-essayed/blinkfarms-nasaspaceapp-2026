import { NextResponse } from 'next/server';
import { appliedMigrationVersions, databaseKind } from '@/lib/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Owner check after setting DATABASE_URL: which backend is live + schema
 *  version. Never returns the connection string or any credential. */
export async function GET() {
  try {
    const migrations = await appliedMigrationVersions();
    return NextResponse.json({ success: true, database: databaseKind(), migrations });
  } catch (err) {
    console.error('db-status failed:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { success: false, database: databaseKind(), error: 'database_unreachable' },
      { status: 503 });
  }
}
