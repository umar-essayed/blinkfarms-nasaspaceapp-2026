-- ==============================================================================
-- BlinkFarms — Supabase PostgreSQL & pgvector Schema
--
-- Security model:
--   * Every user-owned row carries owner_id -> auth.users(id).
--   * Row Level Security isolates tenants: an authenticated user can only
--     read/write rows where owner_id = auth.uid(). There is no policy that
--     grants an authenticated user access to other users' farms, field
--     memory, or rotation plans.
--   * crop_catalog / agronomic_knowledge are public read-only reference
--     data; writes require the service role (which bypasses RLS) and are
--     denied to anon/authenticated by the absence of write policies.
--   * Seed/demo farms have owner_id NULL, so RLS hides them from every
--     anon/authenticated user; only the service role can see them.
--
-- This file is idempotent: it can be re-run against an existing database.
-- Tables/columns are created if missing, policies are dropped and recreated,
-- and seed rows use fixed UUIDs with ON CONFLICT DO NOTHING.
-- ==============================================================================

-- 1. Extensions
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ------------------------------------------------------------------------------
-- 2. PROFILES (one row per Supabase auth user)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email VARCHAR(255),
    name VARCHAR(255),
    avatar_url TEXT,
    role VARCHAR(50) NOT NULL DEFAULT 'farmer',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 3. FARMS & PARCELS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS farms (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid(),
    name VARCHAR(255) NOT NULL,
    owner_name VARCHAR(255),
    country VARCHAR(100) DEFAULT 'Egypt',
    latitude DOUBLE PRECISION NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
    longitude DOUBLE PRECISION NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
    polygon_geojson JSONB,
    clean_buffer_geojson JSONB,
    area_ha DOUBLE PRECISION DEFAULT 10.0 CHECK (area_ha > 0),
    soil_type VARCHAR(150),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
-- Upgrade path for databases created before owner isolation existed.
ALTER TABLE farms ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE farms ALTER COLUMN owner_id SET DEFAULT auth.uid();
CREATE INDEX IF NOT EXISTS farms_owner_id_idx ON farms (owner_id);

-- ------------------------------------------------------------------------------
-- 4. FIELD MEMORY STATES
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS field_memory_states (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    farm_id UUID REFERENCES farms(id) ON DELETE CASCADE,
    owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid(),
    carryover_water_fraction DOUBLE PRECISION,
    stress_frequency_36m DOUBLE PRECISION,
    accumulated_heat_load DOUBLE PRECISION,
    soil_error_index DOUBLE PRECISION,
    hardpan_detected BOOLEAN,
    salinity_risk VARCHAR(50),
    previous_crop_id VARCHAR(50),
    last_updated TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
ALTER TABLE field_memory_states ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE field_memory_states ALTER COLUMN owner_id SET DEFAULT auth.uid();
CREATE INDEX IF NOT EXISTS field_memory_states_owner_id_idx ON field_memory_states (owner_id);
CREATE INDEX IF NOT EXISTS field_memory_states_farm_id_idx ON field_memory_states (farm_id);

-- ------------------------------------------------------------------------------
-- 5. MASTER CROP CATALOG (public read-only reference data)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS crop_catalog (
    crop_id VARCHAR(50) PRIMARY KEY,
    name_ar VARCHAR(100) NOT NULL,
    name_en VARCHAR(100) NOT NULL,
    botanical_family VARCHAR(50) NOT NULL,
    season VARCHAR(20) NOT NULL, -- summer, winter, perennial
    kc_ini DOUBLE PRECISION NOT NULL,
    kc_mid DOUBLE PRECISION NOT NULL,
    kc_end DOUBLE PRECISION NOT NULL,
    ky DOUBLE PRECISION NOT NULL,
    depletion_p DOUBLE PRECISION NOT NULL,
    root_depth_max_m DOUBLE PRECISION NOT NULL,
    t_base DOUBLE PRECISION NOT NULL,
    t_opt DOUBLE PRECISION NOT NULL,
    t_max DOUBLE PRECISION NOT NULL,
    gdd_maturity INTEGER NOT NULL,
    water_requirement_mm DOUBLE PRECISION NOT NULL,
    salinity_tolerance_ds_m DOUBLE PRECISION NOT NULL,
    nitrogen_fixation_kg_ha DOUBLE PRECISION NOT NULL,
    residue_biomass_t_ha DOUBLE PRECISION NOT NULL,
    avg_cost_per_ha DOUBLE PRECISION NOT NULL,
    avg_revenue_per_ha DOUBLE PRECISION NOT NULL,
    market_liquidity VARCHAR(20) DEFAULT 'high'
);

-- ------------------------------------------------------------------------------
-- 6. ROTATION SIMULATION PLANS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rotation_simulation_plans (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    farm_id UUID REFERENCES farms(id) ON DELETE CASCADE,
    owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid(),
    strategy_id VARCHAR(50) NOT NULL,
    title_ar VARCHAR(255) NOT NULL,
    title_en VARCHAR(255) NOT NULL,
    year_1_crop_id VARCHAR(50) REFERENCES crop_catalog(crop_id),
    year_2_crop_id VARCHAR(50) REFERENCES crop_catalog(crop_id),
    year_3_crop_id VARCHAR(50) REFERENCES crop_catalog(crop_id),
    total_water_use_m3_ha DOUBLE PRECISION NOT NULL,
    total_water_saved_percent DOUBLE PRECISION NOT NULL,
    total_nitrogen_added_kg_ha DOUBLE PRECISION NOT NULL,
    avg_failure_risk_percent DOUBLE PRECISION NOT NULL,
    total_net_profit_usd_ha DOUBLE PRECISION NOT NULL,
    soil_health_index_score DOUBLE PRECISION NOT NULL,
    topsis_closeness DOUBLE PRECISION NOT NULL CHECK (topsis_closeness >= 0 AND topsis_closeness <= 1),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
ALTER TABLE rotation_simulation_plans ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE rotation_simulation_plans ALTER COLUMN owner_id SET DEFAULT auth.uid();
CREATE INDEX IF NOT EXISTS rotation_simulation_plans_owner_id_idx ON rotation_simulation_plans (owner_id);
CREATE INDEX IF NOT EXISTS rotation_simulation_plans_farm_id_idx ON rotation_simulation_plans (farm_id);

-- ------------------------------------------------------------------------------
-- 7. SEMANTIC AGRONOMIC KNOWLEDGE BASE (pgvector; public read-only)
--    Rows are only searchable once real embeddings are stored; an empty
--    embedding never matches (NULL distance), so no fake knowledge is served.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS agronomic_knowledge (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    title VARCHAR(255) NOT NULL,
    category VARCHAR(100) NOT NULL,
    content_ar TEXT NOT NULL,
    content_en TEXT NOT NULL,
    embedding vector(1536),
    metadata JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agronomic_knowledge_embedding_hnsw_idx
ON agronomic_knowledge
USING hnsw (embedding vector_cosine_ops);

-- Cosine similarity RPC. Requires a real query embedding of the same
-- dimension; there is no text-only path that invents results.
CREATE OR REPLACE FUNCTION match_agronomic_knowledge (
    query_embedding vector(1536),
    match_threshold DOUBLE PRECISION DEFAULT 0.65,
    match_count INT DEFAULT 4
)
RETURNS TABLE (
    id UUID,
    title VARCHAR(255),
    category VARCHAR(100),
    content_ar TEXT,
    content_en TEXT,
    similarity DOUBLE PRECISION
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    SELECT
        k.id,
        k.title,
        k.category,
        k.content_ar,
        k.content_en,
        1 - (k.embedding <=> query_embedding) AS similarity
    FROM agronomic_knowledge k
    WHERE k.embedding IS NOT NULL
      AND 1 - (k.embedding <=> query_embedding) > match_threshold
    ORDER BY similarity DESC
    LIMIT LEAST(GREATEST(match_count, 0), 50);
$$;

-- ------------------------------------------------------------------------------
-- 8. DEMO SEED FARMS (ownerless => invisible under RLS; idempotent)
--    Fixed UUIDs + ON CONFLICT DO NOTHING: re-running never duplicates rows.
--    These are labeled demo samples, not official farm records.
-- ------------------------------------------------------------------------------
INSERT INTO farms (id, owner_id, name, owner_name, country, latitude, longitude, area_ha, soil_type)
VALUES
('00000000-0000-4000-8000-000000000001', NULL, 'DEMO sample field — AmeriFlux US-Ne1 area', 'demo seed (no owner)', 'USA', 41.165, -96.476, 65.0, 'Deep Silty Clay Loam'),
('00000000-0000-4000-8000-000000000002', NULL, 'DEMO حقل عينة — توشكى', 'demo seed (no owner)', 'Egypt', 22.684, 31.543, 120.0, 'Sandy Loam'),
('00000000-0000-4000-8000-000000000003', NULL, 'DEMO حقل عينة — المنيا', 'demo seed (no owner)', 'Egypt', 28.312, 30.714, 25.0, 'Alluvial Clay Loam')
ON CONFLICT (id) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 9. ROW LEVEL SECURITY — owner isolation
--    Legacy permissive policies are dropped first so re-running this file
--    on an old database actually closes the hole instead of erroring out.
-- ------------------------------------------------------------------------------
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE farms ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_memory_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE rotation_simulation_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE crop_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE agronomic_knowledge ENABLE ROW LEVEL SECURITY;

-- Drop legacy policies (pre-owner-isolation) if present.
DROP POLICY IF EXISTS "Allow public read access to crop catalog" ON crop_catalog;
DROP POLICY IF EXISTS "Allow public read access to agronomic knowledge" ON agronomic_knowledge;
DROP POLICY IF EXISTS "Allow authenticated read and insert on farms" ON farms;
DROP POLICY IF EXISTS "Allow authenticated read and insert on field memory" ON field_memory_states;
DROP POLICY IF EXISTS "Allow authenticated read and insert on rotation plans" ON rotation_simulation_plans;

-- Drop current policies so they can be recreated idempotently.
DROP POLICY IF EXISTS "profiles_select_own" ON profiles;
DROP POLICY IF EXISTS "profiles_insert_own" ON profiles;
DROP POLICY IF EXISTS "profiles_update_own" ON profiles;
DROP POLICY IF EXISTS "farms_owner_all" ON farms;
DROP POLICY IF EXISTS "field_memory_owner_all" ON field_memory_states;
DROP POLICY IF EXISTS "rotation_plans_owner_all" ON rotation_simulation_plans;
DROP POLICY IF EXISTS "crop_catalog_public_read" ON crop_catalog;
DROP POLICY IF EXISTS "agronomic_knowledge_public_read" ON agronomic_knowledge;

-- Profiles: a user sees and edits only their own profile row.
CREATE POLICY "profiles_select_own"
    ON profiles FOR SELECT TO authenticated
    USING (id = auth.uid());
CREATE POLICY "profiles_insert_own"
    ON profiles FOR INSERT TO authenticated
    WITH CHECK (id = auth.uid());
CREATE POLICY "profiles_update_own"
    ON profiles FOR UPDATE TO authenticated
    USING (id = auth.uid())
    WITH CHECK (id = auth.uid());

-- Farms: full access only to rows the caller owns. WITH CHECK also stops
-- creating or reassigning a farm under someone else's owner_id.
CREATE POLICY "farms_owner_all"
    ON farms FOR ALL TO authenticated
    USING (owner_id = auth.uid())
    WITH CHECK (owner_id = auth.uid());

-- Field memory: owner must match AND the referenced farm (if any) must
-- belong to the caller.
CREATE POLICY "field_memory_owner_all"
    ON field_memory_states FOR ALL TO authenticated
    USING (
        owner_id = auth.uid()
        AND (farm_id IS NULL OR EXISTS (
            SELECT 1 FROM farms f WHERE f.id = farm_id AND f.owner_id = auth.uid()
        ))
    )
    WITH CHECK (
        owner_id = auth.uid()
        AND (farm_id IS NULL OR EXISTS (
            SELECT 1 FROM farms f WHERE f.id = farm_id AND f.owner_id = auth.uid()
        ))
    );

-- Rotation plans: same owner + owned-farm rule.
CREATE POLICY "rotation_plans_owner_all"
    ON rotation_simulation_plans FOR ALL TO authenticated
    USING (
        owner_id = auth.uid()
        AND (farm_id IS NULL OR EXISTS (
            SELECT 1 FROM farms f WHERE f.id = farm_id AND f.owner_id = auth.uid()
        ))
    )
    WITH CHECK (
        owner_id = auth.uid()
        AND (farm_id IS NULL OR EXISTS (
            SELECT 1 FROM farms f WHERE f.id = farm_id AND f.owner_id = auth.uid()
        ))
    );

-- Reference data: public read-only. No INSERT/UPDATE/DELETE policies for
-- anon/authenticated, so writes are denied; service role bypasses RLS.
CREATE POLICY "crop_catalog_public_read"
    ON crop_catalog FOR SELECT TO anon, authenticated
    USING (true);
CREATE POLICY "agronomic_knowledge_public_read"
    ON agronomic_knowledge FOR SELECT TO anon, authenticated
    USING (true);
