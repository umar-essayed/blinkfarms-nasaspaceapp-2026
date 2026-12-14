# ==============================================================================
# BlinkFarms — Supabase crop-catalog seed
#
# Seeds ONLY the crop_catalog table, from the repository's real crop data
# file (blinkui/src/lib/fao_categorized_crops.json). It does not seed farms
# (real or fake), field memory, or knowledge-base entries: the previous
# version also inserted hand-written "agronomic knowledge" rows with
# invented source metadata and no embeddings, which semantic search could
# never match; that is removed.
#
# Honesty rules:
#   * SUPABASE_URL and SUPABASE_KEY must be set; there is no placeholder
#     project URL fallback.
#   * Column values come from the source file. Where the schema requires
#     a column the source does not provide (see REQUIRED_COLUMNS), the
#     seed refuses to invent a value: it reports the gap and does not
#     upsert, unless the operator passes explicit column_defaults, which
#     are then the operator's stated values, not fabricated ones.
#   * Failures raise / exit non-zero instead of printing and continuing.
#
# Usage:
#   python -m blinkengine.database.seed_supabase --dry-run   # parse only
#   SUPABASE_URL=... SUPABASE_KEY=... python -m blinkengine.database.seed_supabase
# ==============================================================================

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

# blinkengine/database/seed_supabase.py -> repo root -> blinkui crop data.
_REPO_ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
DEFAULT_CROP_SOURCE_PATH = os.path.join(
    _REPO_ROOT, "blinkui", "src", "lib", "fao_categorized_crops.json"
)

# crop_catalog column -> key in fao_categorized_crops.json crop objects.
# A column mapped to None has no source field; see module docstring.
COLUMN_SOURCES: Dict[str, Optional[str]] = {
    "crop_id": "id",
    "name_ar": "name_ar",
    "name_en": "name_en",
    "botanical_family": "botanical_family",
    "season": "season",
    "kc_ini": "kc_ini",
    "kc_mid": "kc_mid",
    "kc_end": "kc_end",
    "ky": "ky",
    "depletion_p": "depletion_p",
    "root_depth_max_m": "root_depth_m",
    "t_base": "t_base",
    "t_opt": None,                    # source has t_max_optimal, not t_opt
    "t_max": "t_crit_flowering",
    "gdd_maturity": None,             # not present in the source file
    "water_requirement_mm": "water_need_mm",
    "salinity_tolerance_ds_m": "salinity_threshold_dsm",
    "nitrogen_fixation_kg_ha": "n_fixation_kg_ha",
    "residue_biomass_t_ha": "residue_ton_ha",
    # Source economics are EGP per feddan (baseline_cost_egp_feddan,
    # price_egp_ton); these columns have no documented currency/unit, so
    # converting silently would mislabel the values.
    "avg_cost_per_ha": None,
    "avg_revenue_per_ha": None,
    "market_liquidity": None,         # schema default 'high' applies if omitted
}

# Columns the schema declares NOT NULL without a default
# (blinkengine/database/supabase_schema.sql, crop_catalog).
REQUIRED_COLUMNS = [
    column for column in COLUMN_SOURCES if column != "market_liquidity"
]


class SeedError(RuntimeError):
    """Raised when seeding cannot proceed honestly or the request fails."""


def load_crop_rows(
    source_path: str = DEFAULT_CROP_SOURCE_PATH,
    column_defaults: Optional[Dict[str, Any]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Parse the crop source file into crop_catalog rows.

    Returns (rows, report). Rows contain only sourced values plus any
    operator-supplied column_defaults. The report lists required columns
    that have no source value, per the honesty rules above.
    """
    resolved = os.path.realpath(source_path)
    if not resolved.endswith(".json") or not os.path.isfile(resolved):
        raise SeedError(f"crop source file not found: {source_path}")
    with open(resolved, "r", encoding="utf-8") as fh:
        payload = json.load(fh)
    crops = payload.get("crops") if isinstance(payload, dict) else None
    if not isinstance(crops, list) or not crops:
        raise SeedError(f"crop source {resolved} has no non-empty 'crops' list")

    defaults = dict(column_defaults or {})
    unknown_defaults = sorted(set(defaults) - set(COLUMN_SOURCES))
    if unknown_defaults:
        raise SeedError(f"column_defaults for unknown columns: {unknown_defaults}")

    rows: List[Dict[str, Any]] = []
    missing_by_column: Dict[str, int] = {}
    skipped: List[str] = []
    for crop in crops:
        if not isinstance(crop, dict) or not crop.get("id"):
            skipped.append(repr(crop)[:80])
            continue
        row: Dict[str, Any] = {}
        for column, source_key in COLUMN_SOURCES.items():
            value = crop.get(source_key) if source_key else None
            if value is None and column in defaults:
                value = defaults[column]
            if value is None:
                if column in REQUIRED_COLUMNS:
                    missing_by_column[column] = missing_by_column.get(column, 0) + 1
                continue
            row[column] = value
        rows.append(row)

    report = {
        "source_path": resolved,
        "crops_in_source": len(crops),
        "rows_built": len(rows),
        "skipped_entries": skipped,
        "missing_required_columns": missing_by_column,
        "operator_supplied_defaults": sorted(defaults),
        "complete": not missing_by_column and not skipped,
    }
    return rows, report


def _validate_supabase_url(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("https", "http") or not parsed.netloc:
        raise SeedError("SUPABASE_URL must be a valid http(s) URL")
    if "your-project" in parsed.netloc:
        raise SeedError("SUPABASE_URL is still the placeholder project URL")
    if parsed.scheme == "http" and parsed.hostname not in ("localhost", "127.0.0.1"):
        raise SeedError("SUPABASE_URL must use https (http is allowed only for localhost)")
    return url.rstrip("/")


def seed_database(
    dry_run: bool = False,
    source_path: str = DEFAULT_CROP_SOURCE_PATH,
    column_defaults: Optional[Dict[str, Any]] = None,
    supabase_url: Optional[str] = None,
    supabase_key: Optional[str] = None,
    timeout_seconds: float = 30.0,
) -> Dict[str, Any]:
    """Upsert crop_catalog from the source file, or report why not.

    With dry_run=True nothing is sent and no credentials are required.
    Otherwise SUPABASE_URL / SUPABASE_KEY must be configured and every
    required column must have a sourced or operator-supplied value;
    incomplete rows are never padded with invented numbers.
    """
    rows, report = load_crop_rows(source_path, column_defaults)
    result: Dict[str, Any] = {
        "success": False,
        "dry_run": dry_run,
        "crops_parsed": report["rows_built"],
        "crops_upserted": 0,
        "report": report,
    }
    if dry_run:
        result["success"] = True
        result["status"] = "dry_run_complete" if report["complete"] else "dry_run_incomplete_source"
        return result

    if not report["complete"]:
        raise SeedError(
            "crop source does not provide required crop_catalog columns "
            f"{sorted(report['missing_required_columns'])}; refusing to invent "
            "values. Add them to the source, relax the schema, or pass "
            "explicit column_defaults."
        )

    url = _validate_supabase_url(
        supabase_url if supabase_url is not None else os.getenv("SUPABASE_URL", "")
    )
    key = supabase_key if supabase_key is not None else os.getenv("SUPABASE_KEY", "")
    if not key:
        raise SeedError("SUPABASE_KEY is not set; refusing to seed without credentials")

    request = urllib.request.Request(
        f"{url}/rest/v1/crop_catalog",
        data=json.dumps(rows).encode("utf-8"),
        headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            status = response.status
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:500]
        raise SeedError(f"Supabase crop_catalog upsert failed: HTTP {exc.code}: {body}") from exc
    except urllib.error.URLError as exc:
        raise SeedError(f"Supabase crop_catalog upsert failed: {exc.reason}") from exc

    result.update({
        "success": True,
        "status": "upserted",
        "http_status": status,
        "crops_upserted": len(rows),
    })
    return result


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Seed Supabase crop_catalog from the repo crop data.")
    parser.add_argument("--dry-run", action="store_true",
                        help="parse and report only; no credentials, no network")
    parser.add_argument("--source", default=DEFAULT_CROP_SOURCE_PATH,
                        help="path to fao_categorized_crops.json")
    args = parser.parse_args(argv)
    try:
        result = seed_database(dry_run=args.dry_run, source_path=args.source)
    except SeedError as exc:
        print(f"seed failed: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
