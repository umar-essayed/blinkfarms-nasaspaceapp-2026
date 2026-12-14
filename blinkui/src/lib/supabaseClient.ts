// ==============================================================================
// BlinkFarms — Supabase TypeScript Client (Frontend & API Routes)
//
// The client is created ONLY when NEXT_PUBLIC_SUPABASE_URL (a valid https URL)
// and NEXT_PUBLIC_SUPABASE_ANON_KEY are both set. When they are missing,
// `supabase` is null and `isSupabaseConfigured` is false, so callers must
// disable Supabase-backed features with an honest notice instead of crashing
// at import/build time or pretending auth succeeded.
//
// Only the anon (publishable) key belongs here. A service-role key must
// never be exposed through a NEXT_PUBLIC_* variable.
// ==============================================================================

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface FarmRecord {
  id: string;
  owner_id: string | null;
  name: string;
  latitude: number;
  longitude: number;
  area_ha: number;
  soil_type: string;
}

export interface FieldMemoryRecord {
  id: string;
  farm_id: string;
  owner_id: string | null;
  carryover_water_fraction: number;
  stress_frequency_36m: number;
  accumulated_heat_load: number;
  soil_error_index: number;
  hardpan_detected: boolean;
  salinity_risk: string;
  previous_crop_id: string;
}

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

function isValidSupabaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export const isSupabaseConfigured = Boolean(
  SUPABASE_URL && SUPABASE_ANON_KEY && isValidSupabaseUrl(SUPABASE_URL)
);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
    })
  : null;

/**
 * Semantic knowledge search.
 *
 * Returns an empty list unless a real embedding for the query can be
 * produced and matched through the `match_agronomic_knowledge` RPC.
 * No embedding provider is wired up yet, and the RPC requires a
 * `query_embedding` vector, so this currently returns [] rather than
 * fabricating agronomic advice or claiming a search happened.
 * Wire an embedding model (same dimension as the schema, 1536) here
 * before enabling this feature.
 */
export async function searchSemanticKnowledge(
  _query: string,
  _lang: 'ar' | 'en' = 'ar'
): Promise<string[]> {
  return [];
}
