// Server-side engine health proxy. The browser must not call the engine
// directly: its origin is not in the engine's CORS allowlist (measured
// r8 E2E: settings said «مش بيرد» while the engine was healthy), and the
// engine URL/key belong on the server like every other proxy route.
import { NextResponse } from 'next/server';
import { checkPythonEngineHealth } from '@/lib/pythonBridgeClient';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const health = await checkPythonEngineHealth(4000);
  return NextResponse.json(
    { success: health.healthy, ...health },
    { status: health.healthy ? 200 : 502 },
  );
}
