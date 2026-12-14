# ==============================================================================
# BlinkFarms — FieldMemoryStore & 16D Vector Engine
# Per-field state records + hybrid cosine/RBF similarity over caller-supplied
# inputs. This module does NOT fetch SoilGrids, SRTM, GRACE-FO, SMAP,
# ECOSTRESS, or any other dataset: every value it stores is either supplied
# by the caller or an explicitly labelled assumption default (see
# ASSUMPTION_DEFAULTS and each record's "input_provenance").
#
# Honesty contract (audit items 42-46):
#   * No synthetic 5-year / 10-year history is generated or stored as fact.
#     History is "unavailable" until a real, configured source provides
#     seasons that each carry a non-empty "source" label.
#   * The regional analogue scenarios below are hand-written simulation
#     examples, not empirical observations. They are excluded from analogue
#     search unless the caller explicitly opts in, and they never enter a
#     field record or a decision by default.
#   * Persistence is atomic (temp file + os.replace) and JSON-safe for
#     NumPy types; a failed save never truncates the previous cache and
#     never silently diverges memory from disk.
#
# Documented API breaks vs. the previous version:
#   * register_or_update_field no longer fabricates
#     "temporal_history_20seasons" (now an empty list) and adds
#     "history" / "input_provenance" / "data_kind" to the record.
#     Optional numeric parameters now default to None internally so that
#     assumption defaults can be labelled; resolved values are unchanged.
#   * find_top_k_analogues returns [] by default (there is no real
#     analogue library). Pass include_simulation_examples=True to search
#     the labelled simulation scenarios; results then carry
#     "data_kind": "simulation_example", "is_empirical": False and
#     "simulated_outcome" instead of the old invented "empirical_outcome".
#   * ingest_5year_history no longer invents 10 seasons or returns
#     success/"5YR_MEMORY_PERSISTED" without a real source; it returns
#     success=False / status="HISTORY_UNAVAILABLE" and leaves any existing
#     field record untouched.
#   * Invalid field_id / impossible numeric inputs raise ValueError on
#     write paths (get_field returns None). Persistence failures raise
#     FieldMemoryPersistenceError instead of being swallowed.
#   * get_field returns a deep copy; mutating it does not corrupt the store.
#   * _generate_synthetic_10yr_baseline was removed.
# ==============================================================================

import copy
import json
import math
import os
import re
import tempfile
import threading
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

_STORE_DIR = os.path.dirname(os.path.abspath(__file__))
_DEFAULT_CACHE_PATH = os.path.join(_STORE_DIR, "field_memory_cache.json")
# Backwards-compatible name; the effective path may be overridden per
# instance or via BLINKFARMS_FIELD_MEMORY_CACHE.
_PERSISTENT_CACHE_PATH = _DEFAULT_CACHE_PATH

# Assumption defaults used only when the caller supplies nothing. These are
# modelling assumptions, NOT measurements and NOT values fetched from
# SoilGrids / SRTM / GRACE-FO. Records label every defaulted input as
# {"source": "assumption_default", "dataset": None}.
ASSUMPTION_DEFAULTS: Dict[str, Any] = {
    "soil_type": "sandy_loam",
    "sand_pct": 65.0,
    "clay_pct": 18.0,
    "soc_g_kg": 7.5,
    "srtm_slope_pct": 1.8,        # assumed slope; not read from SRTM
    "twi": 6.0,                   # assumed topographic wetness index
    "grace_anomaly_cm_yr": -1.2,  # assumed groundwater trend; not GRACE-FO
    "current_ec_dsm": 2.4,
    "hardpan_detected": False,
    "theta_carryover_frac": 0.50,
    "residual_n_kg_ha": 40.0,
    "drought_freq_ratio": 0.25,
    "mean_temp_anomaly_c": 1.1,
    "wind_speed_mean_ms": 4.3,
    "gdd_seasonal_sum": 1600.0,
    "mean_esi": 0.70,
    "flash_drought_count_3yr": 1,
}

_FIELD_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


class FieldMemoryPersistenceError(RuntimeError):
    """Raised when the on-disk cache cannot be written atomically."""


def validate_field_id(field_id: Any) -> str:
    """Return field_id if it is a safe identifier, else raise ValueError.

    Field ids are registry keys, never file paths; rejecting separators and
    ".." keeps one field from aliasing or escaping another's record.
    """
    if not isinstance(field_id, str) or not _FIELD_ID_RE.match(field_id) or ".." in field_id:
        raise ValueError(
            "field_id must be 1-128 chars of [A-Za-z0-9._-], start with an "
            "alphanumeric, and contain no '..' or path separators"
        )
    return field_id


def _is_valid_field_id(field_id: Any) -> bool:
    try:
        validate_field_id(field_id)
        return True
    except ValueError:
        return False


def to_json_safe(value: Any) -> Any:
    """Convert NumPy / tuple values to plain JSON-safe Python values.

    Raises ValueError on non-finite floats so NaN/Infinity can never be
    written into the cache as invalid JSON.
    """
    if isinstance(value, np.ndarray):
        return [to_json_safe(v) for v in value.tolist()]
    if isinstance(value, (np.bool_, bool)):
        return bool(value)
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, (np.floating, float)):
        out = float(value)
        if not math.isfinite(out):
            raise ValueError(f"non-finite numeric value is not JSON-safe: {out!r}")
        return out
    if isinstance(value, dict):
        return {str(k): to_json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [to_json_safe(v) for v in value]
    return value


def _require_finite(name: str, value: Any, lo: float, hi: float) -> float:
    try:
        out = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a number, got {value!r}") from None
    if not math.isfinite(out) or not (lo <= out <= hi):
        raise ValueError(f"{name} must be finite and within [{lo}, {hi}], got {value!r}")
    return out


def _validate_polygon(polygon_coords: Any) -> List[List[float]]:
    if not isinstance(polygon_coords, (list, tuple)) or len(polygon_coords) == 0:
        raise ValueError("polygon_coords must be a non-empty list of [lat, lon] pairs")
    cleaned: List[List[float]] = []
    for pair in polygon_coords:
        if not isinstance(pair, (list, tuple)) or len(pair) != 2:
            raise ValueError(f"polygon_coords entries must be [lat, lon] pairs, got {pair!r}")
        lat = _require_finite("polygon latitude", pair[0], -90.0, 90.0)
        lon = _require_finite("polygon longitude", pair[1], -180.0, 180.0)
        cleaned.append([lat, lon])
    return cleaned


# ------------------------------------------------------------------------------
# 1. Saxton & Rawls (2006) pedotransfer functions.
#    Pure equations over caller-supplied texture inputs; no SoilGrids fetch.
# ------------------------------------------------------------------------------
def calc_saxton_rawls_hydrology(
    sand_pct: float,
    clay_pct: float,
    soc_g_kg: float = 8.0,
    bulk_density_g_cm3: float = 1.35,
) -> Dict[str, float]:
    """
    Computes permanent wilting point (theta_wp), field capacity (theta_fc),
    and saturation porosity (theta_s) using Saxton & Rawls (2006) equations.
    Inputs are whatever the caller passes (measured or assumed); this
    function does not retrieve them from SoilGrids or any other dataset.
    """
    sand_pct = _require_finite("sand_pct", sand_pct, 0.0, 100.0)
    clay_pct = _require_finite("clay_pct", clay_pct, 0.0, 100.0)
    if sand_pct + clay_pct > 100.0:
        raise ValueError(f"sand_pct + clay_pct must be <= 100, got {sand_pct} + {clay_pct}")
    soc_g_kg = _require_finite("soc_g_kg", soc_g_kg, 0.0, 200.0)

    S = float(np.clip(sand_pct / 100.0, 0.01, 0.98))
    C = float(np.clip(clay_pct / 100.0, 0.01, 0.90))
    OM = float(np.clip((soc_g_kg / 10.0) * 1.724, 0.1, 8.0))  # Soil organic matter %

    theta_1500 = (
        -0.024 * S + 0.487 * C + 0.006 * OM
        + 0.005 * (S * OM) - 0.013 * (C * OM) + 0.068 * (S * C) + 0.031
    )
    theta_wp = float(np.clip(theta_1500 + (0.14 * theta_1500 - 0.02), 0.03, 0.35))

    theta_33 = (
        -0.251 * S + 0.195 * C + 0.011 * OM
        + 0.006 * (S * OM) - 0.027 * (C * OM) + 0.452 * (S * C) + 0.299
    )
    theta_fc = float(np.clip(
        theta_33 + (1.283 * (theta_33 ** 2) - 0.374 * theta_33 - 0.015),
        theta_wp + 0.04, 0.52,
    ))

    theta_s_33 = (
        0.278 * S + 0.034 * C + 0.022 * OM
        - 0.018 * (S * OM) - 0.027 * (C * OM) - 0.584 * (S * C) + 0.078
    )
    theta_s = float(np.clip(theta_fc + theta_s_33 - 0.097 * S + 0.043, theta_fc + 0.02, 0.65))
    awc = theta_fc - theta_wp

    # RUSLE K-factor via geometric mean diameter (Shirazi & Boersma, 1984)
    silt_pct = max(1.0, 100.0 - sand_pct - clay_pct)
    dg = float(np.exp(S * np.log(1.0) + (silt_pct / 100.0) * np.log(0.026) + C * np.log(0.002)))
    k_rusle = 0.0034 + 0.0405 * float(np.exp(-0.5 * (((np.log(dg) + 1.659) / 0.7101) ** 2)))
    k_rusle = float(np.clip(k_rusle, 0.015, 0.055))

    return {
        "theta_wp": float(round(theta_wp, 3)),
        "theta_fc": float(round(theta_fc, 3)),
        "theta_s": float(round(theta_s, 3)),
        "awc": float(round(awc, 3)),
        "k_rusle": float(round(k_rusle, 4)),
    }


# ------------------------------------------------------------------------------
# 2. 16-dimensional agro-climatic state vector (v_field in [0, 1]^16).
#    Parameter defaults are modelling assumptions, not observations.
# ------------------------------------------------------------------------------
VECTOR_DIM_NAMES = [
    "v01_theta_carryover", "v02_ec_salinity", "v03_hardpan_severity",
    "v04_residual_n", "v05_soc_content", "v06_drought_freq",
    "v07_grace_gws_stress", "v08_twi_drainage", "v09_clay_fraction",
    "v10_sand_fraction", "v11_temp_anomaly", "v12_wind_exposure",
    "v13_gdd_rate", "v14_eta_stress_gap", "v15_flash_drought_shocks",
    "v16_erodibility_k",
]


def generate_16d_field_vector(
    theta_carryover_frac: float = 0.45,
    ec_salinity_dsm: float = 2.2,
    hardpan_severity: float = 0.0,
    residual_n_kg_ha: float = 40.0,
    soc_g_kg: float = 8.5,
    drought_freq_ratio: float = 0.20,
    grace_gws_anomaly_cm_yr: float = -1.2,
    twi: float = 6.5,
    clay_pct: float = 25.0,
    sand_pct: float = 60.0,
    mean_temp_anomaly_c: float = 1.2,
    wind_speed_mean_ms: float = 4.2,
    gdd_seasonal_sum: float = 1650.0,
    mean_esi: float = 0.72,
    flash_drought_count_3yr: int = 1,
    k_erodibility: float = 0.035,
) -> np.ndarray:
    """Normalize caller-supplied (or assumed-default) inputs into [0, 1]^16.

    Every default above is an assumption, not a fetched observation; in
    particular grace_gws_anomaly_cm_yr is not read from GRACE-FO and twi is
    not derived from SRTM. Callers that need provenance should pass values
    explicitly and record where they came from (register_or_update_field
    does this in "input_provenance").
    """
    inputs = [
        theta_carryover_frac, ec_salinity_dsm, hardpan_severity,
        residual_n_kg_ha, soc_g_kg, drought_freq_ratio,
        grace_gws_anomaly_cm_yr, twi, clay_pct, sand_pct,
        mean_temp_anomaly_c, wind_speed_mean_ms, gdd_seasonal_sum,
        mean_esi, flash_drought_count_3yr, k_erodibility,
    ]
    for value in inputs:
        if not math.isfinite(float(value)):
            raise ValueError(f"16D vector inputs must be finite, got {value!r}")

    v = np.zeros(16, dtype=np.float64)
    v[0] = float(np.clip(theta_carryover_frac, 0.0, 1.0))
    v[1] = float(np.clip(ec_salinity_dsm / 12.0, 0.0, 1.0))
    v[2] = float(np.clip(hardpan_severity, 0.0, 1.0))
    v[3] = float(np.clip(residual_n_kg_ha / 200.0, 0.0, 1.0))
    v[4] = float(np.clip(soc_g_kg / 30.0, 0.0, 1.0))
    v[5] = float(np.clip(drought_freq_ratio, 0.0, 1.0))
    v[6] = float(np.clip(max(0.0, -grace_gws_anomaly_cm_yr) / 4.0, 0.0, 1.0))
    v[7] = float(np.clip((twi - 4.0) / 10.0, 0.0, 1.0))
    v[8] = float(np.clip(clay_pct / 100.0, 0.0, 1.0))
    v[9] = float(np.clip(sand_pct / 100.0, 0.0, 1.0))
    v[10] = float(np.clip((mean_temp_anomaly_c + 4.0) / 8.0, 0.0, 1.0))
    v[11] = float(np.clip(wind_speed_mean_ms / 8.0, 0.0, 1.0))
    v[12] = float(np.clip(gdd_seasonal_sum / 2500.0, 0.0, 1.0))
    v[13] = float(np.clip(1.0 - mean_esi, 0.0, 1.0))
    v[14] = float(np.clip(flash_drought_count_3yr / 6.0, 0.0, 1.0))
    v[15] = float(np.clip(k_erodibility / 0.06, 0.0, 1.0))
    return v


# ------------------------------------------------------------------------------
# 3. Hybrid centered-cosine + RBF similarity (pure math, unchanged semantics)
# ------------------------------------------------------------------------------
def compute_hybrid_analogue_similarity(
    query_vec: Sequence[float],
    target_vec: Sequence[float],
    gamma: float = 1.5,
    alpha_cosine_weight: float = 0.50,
) -> float:
    """Hybrid similarity in [0, 1]: centered cosine + RBF Euclidean kernel."""
    q = np.asarray(query_vec, dtype=np.float64)
    t = np.asarray(target_vec, dtype=np.float64)
    if q.shape != t.shape or q.ndim != 1 or q.size == 0:
        raise ValueError(f"vectors must be non-empty 1D of equal length, got {q.shape} and {t.shape}")
    if not (np.all(np.isfinite(q)) and np.all(np.isfinite(t))):
        raise ValueError("vectors must contain only finite values")

    q_centered = q - 0.50
    t_centered = t - 0.50
    norm_q = np.linalg.norm(q_centered)
    norm_t = np.linalg.norm(t_centered)
    if norm_q < 1e-9 or norm_t < 1e-9:
        cos_sim = 1.0 if np.allclose(q, t, atol=1e-3) else 0.5
    else:
        cos_sim = max(0.0, float(np.dot(q_centered, t_centered) / (norm_q * norm_t)))

    k_rbf = float(np.exp(-gamma * float(np.sum((q - t) ** 2))))
    hybrid = alpha_cosine_weight * cos_sim + (1.0 - alpha_cosine_weight) * k_rbf
    return float(np.clip(hybrid, 0.0, 1.0))


# ------------------------------------------------------------------------------
# 4. Regional analogue SIMULATION EXAMPLES (not empirical history)
#
# These four scenarios are hand-written illustrations with invented input
# values. They have no farm, source, or measurement behind them, so they
# carry no empirical outcome and are excluded from analogue search and from
# field records unless a caller explicitly opts in for demonstration.
# ------------------------------------------------------------------------------
def _simulation_example(region_id, region_name_ar, scenario_label_ar, vector, note_ar):
    return {
        "region_id": region_id,
        "region_name_ar": region_name_ar,
        "season_label": scenario_label_ar,
        "data_kind": "simulation_example",
        "is_empirical": False,
        "source": None,
        "vector": vector,
        "simulated_outcome": {
            "note_ar": note_ar,
            "note_en": "Illustrative simulation scenario with invented inputs; "
                       "not an observed season and not evidence for decisions.",
        },
    }


SIMULATION_ANALOGUE_EXAMPLES: List[Dict[str, Any]] = [
    _simulation_example(
        "toshka_hyper_arid",
        "توشكى وشرق العوينات (صحراوي شديد الجفاف)",
        "سيناريو محاكاة: صيف شديد الحرارة والجفاف",
        generate_16d_field_vector(
            theta_carryover_frac=0.25, ec_salinity_dsm=4.8, hardpan_severity=0.7,
            residual_n_kg_ha=15.0, soc_g_kg=3.2, drought_freq_ratio=0.75,
            grace_gws_anomaly_cm_yr=-2.8, twi=4.5, clay_pct=8.0, sand_pct=85.0,
            mean_temp_anomaly_c=2.8, wind_speed_mean_ms=5.5, gdd_seasonal_sum=2200.0,
            mean_esi=0.35, flash_drought_count_3yr=4,
            k_erodibility=calc_saxton_rawls_hydrology(85.0, 8.0, 3.2)["k_rusle"],
        ),
        "مثال محاكاة لبيئة صحراوية شديدة الجفاف؛ القيم مدخلات افتراضية وليست قياسات موسم حقيقي.",
    ),
    _simulation_example(
        "delta_alluvial_clay",
        "وسط الدلتا (أراضي طميية قديمة)",
        "سيناريو محاكاة: شتاء معتدل ووفرة رطوبة",
        generate_16d_field_vector(
            theta_carryover_frac=0.65, ec_salinity_dsm=1.8, hardpan_severity=0.1,
            residual_n_kg_ha=80.0, soc_g_kg=18.5, drought_freq_ratio=0.10,
            grace_gws_anomaly_cm_yr=-0.3, twi=9.2, clay_pct=48.0, sand_pct=22.0,
            mean_temp_anomaly_c=0.2, wind_speed_mean_ms=3.1, gdd_seasonal_sum=1350.0,
            mean_esi=0.88, flash_drought_count_3yr=0,
            k_erodibility=calc_saxton_rawls_hydrology(22.0, 48.0, 18.5)["k_rusle"],
        ),
        "مثال محاكاة لأرض طميية بالدلتا؛ القيم مدخلات افتراضية وليست قياسات موسم حقيقي.",
    ),
    _simulation_example(
        "reclaimed_sand_nobariya",
        "غرب الدلتا والنوبارية (رملي مستصلح)",
        "سيناريو محاكاة: صيف بإجهاد ملوحة",
        generate_16d_field_vector(
            theta_carryover_frac=0.35, ec_salinity_dsm=3.8, hardpan_severity=0.3,
            residual_n_kg_ha=45.0, soc_g_kg=6.5, drought_freq_ratio=0.35,
            grace_gws_anomaly_cm_yr=-1.4, twi=5.8, clay_pct=12.0, sand_pct=78.0,
            mean_temp_anomaly_c=1.4, wind_speed_mean_ms=4.4, gdd_seasonal_sum=1850.0,
            mean_esi=0.62, flash_drought_count_3yr=2,
            k_erodibility=calc_saxton_rawls_hydrology(78.0, 12.0, 6.5)["k_rusle"],
        ),
        "مثال محاكاة لأرض رملية مستصلحة؛ القيم مدخلات افتراضية وليست قياسات موسم حقيقي.",
    ),
    _simulation_example(
        "new_valley_farafra",
        "الواحات والوادي الجديد (الفرافرة)",
        "سيناريو محاكاة: شتاء جاف مع طبقة صماء",
        generate_16d_field_vector(
            theta_carryover_frac=0.40, ec_salinity_dsm=2.9, hardpan_severity=0.85,
            residual_n_kg_ha=30.0, soc_g_kg=5.0, drought_freq_ratio=0.45,
            grace_gws_anomaly_cm_yr=-2.1, twi=5.2, clay_pct=18.0, sand_pct=68.0,
            mean_temp_anomaly_c=1.0, wind_speed_mean_ms=4.8, gdd_seasonal_sum=1500.0,
            mean_esi=0.55, flash_drought_count_3yr=1,
            k_erodibility=calc_saxton_rawls_hydrology(68.0, 18.0, 5.0)["k_rusle"],
        ),
        "مثال محاكاة لأرض واحات بطبقة صماء؛ القيم مدخلات افتراضية وليست قياسات موسم حقيقي.",
    ),
]

# Deprecated alias kept for import compatibility. Despite the old name this
# is NOT a library of historical analogues; see SIMULATION_ANALOGUE_EXAMPLES.
REGIONAL_ANALOGUE_LIBRARY = SIMULATION_ANALOGUE_EXAMPLES

HistoryProvider = Callable[[str, float, float], Sequence[Dict[str, Any]]]

_UNAVAILABLE_HISTORY = {
    "status": "unavailable",
    "seasons": [],
    "source": None,
    "reason": "No real historical source is configured for this field; "
              "synthetic history is not generated.",
}


def _validate_history_seasons(seasons: Any) -> List[Dict[str, Any]]:
    """Validate seasons from a real source; every season must name its source."""
    if not isinstance(seasons, (list, tuple)) or len(seasons) == 0:
        raise ValueError("history source returned no seasons")
    cleaned = []
    for season in seasons:
        if not isinstance(season, dict):
            raise ValueError(f"history season must be an object, got {type(season).__name__}")
        source = season.get("source")
        if not isinstance(source, str) or not source.strip():
            raise ValueError(
                "every history season must carry a non-empty 'source' label; "
                "unlabelled seasons are refused so invented data cannot "
                "enter field memory as fact"
            )
        if "season_id" not in season and "year" not in season:
            raise ValueError("every history season must carry 'season_id' or 'year'")
        entry = to_json_safe(dict(season))
        entry["data_kind"] = "sourced_history"
        cleaned.append(entry)
    return cleaned


def _history_provider_from_env() -> Optional[HistoryProvider]:
    """Build a provider from BLINKFARMS_HISTORY_SOURCE_FILE, if configured.

    The file is operator-supplied JSON: either {field_id: [season, ...]} or
    a bare [season, ...] list applied to any field. Each season must carry
    a non-empty "source". This is a configuration hook for real data the
    operator owns; nothing is fetched or invented here.
    """
    path = os.getenv("BLINKFARMS_HISTORY_SOURCE_FILE", "").strip()
    if not path:
        return None

    def provider(field_id: str, center_lat: float, center_lon: float):
        resolved = os.path.realpath(path)
        if not resolved.endswith(".json") or not os.path.isfile(resolved):
            raise ValueError("BLINKFARMS_HISTORY_SOURCE_FILE must point to an existing .json file")
        with open(resolved, "r", encoding="utf-8") as fh:
            payload = json.load(fh)
        if isinstance(payload, dict):
            seasons = payload.get(field_id)
            if seasons is None:
                raise ValueError(f"history source file has no entry for field '{field_id}'")
            return seasons
        if isinstance(payload, list):
            return payload
        raise ValueError("history source file must contain an object or a list of seasons")

    return provider


# ------------------------------------------------------------------------------
# 5. Per-field record store
# ------------------------------------------------------------------------------
class FieldMemoryStore:
    """Per-field records persisted to a local JSON cache.

    A record holds caller-supplied profile inputs (with assumption defaults
    labelled), derived Saxton & Rawls hydrology, a 16D state vector, and
    history only when a real source provided it. There is no SoilGrids /
    SRTM / GRACE-FO / AppEEARS ingestion in this module.
    """

    def __init__(
        self,
        cache_path: Optional[str] = None,
        history_provider: Optional[HistoryProvider] = None,
    ):
        raw_path = cache_path or os.getenv("BLINKFARMS_FIELD_MEMORY_CACHE") or _DEFAULT_CACHE_PATH
        resolved = os.path.realpath(raw_path)
        if not resolved.endswith(".json"):
            raise ValueError(f"field memory cache path must end with .json, got {raw_path!r}")
        self._cache_path = resolved
        self._history_provider = history_provider
        self._lock = threading.Lock()
        self._fields_registry: Dict[str, Dict[str, Any]] = {}
        self.load_error: Optional[str] = None
        self.load_warnings: List[str] = []
        self._load_from_storage()

    # -- persistence ---------------------------------------------------------
    def _load_from_storage(self) -> None:
        if not os.path.exists(self._cache_path):
            return
        try:
            with open(self._cache_path, "r", encoding="utf-8") as fh:
                payload = json.load(fh)
        except Exception as exc:  # corrupt/unreadable: keep file, start empty
            self.load_error = f"field memory cache unreadable, starting empty: {exc}"
            self._fields_registry = {}
            return
        if not isinstance(payload, dict):
            self.load_error = "field memory cache is not a JSON object, starting empty"
            self._fields_registry = {}
            return
        registry: Dict[str, Dict[str, Any]] = {}
        for field_id, record in payload.items():
            if not _is_valid_field_id(field_id) or not isinstance(record, dict):
                self.load_warnings.append(f"dropped invalid cache entry {field_id!r}")
                continue
            registry[field_id] = self._sanitize_loaded_record(field_id, record)
        self._fields_registry = registry

    def _sanitize_loaded_record(self, field_id: str, record: Dict[str, Any]) -> Dict[str, Any]:
        """Strip legacy synthetic history/analogues from older cache files.

        Seasons survive only if they carry a source label; everything the
        old code fabricated (20-season baseline, 5-year summary, invented
        analogues) is removed and history is marked unavailable.
        """
        record = copy.deepcopy(record)
        record["field_id"] = field_id
        history = record.get("history")
        seasons = history.get("seasons") if isinstance(history, dict) else None
        sourced = [
            s for s in (seasons or [])
            if isinstance(s, dict) and isinstance(s.get("source"), str) and s["source"].strip()
        ]
        legacy_keys = [
            k for k in ("temporal_history_20seasons", "dynamic_seasons_history",
                        "five_year_summary", "top_climatic_analogues")
            if record.get(k)
        ]
        if legacy_keys:
            self.load_warnings.append(
                f"field '{field_id}': removed legacy synthetic {legacy_keys} from cache"
            )
        for key in ("dynamic_seasons_history", "five_year_summary", "top_climatic_analogues"):
            record.pop(key, None)
        record["temporal_history_20seasons"] = []
        if sourced:
            record["history"] = {
                "status": "available",
                "seasons": sourced,
                "source": history.get("source"),
            }
        else:
            record["history"] = dict(_UNAVAILABLE_HISTORY)
        return record

    def _save_to_storage(self) -> None:
        """Atomically persist the registry; never truncate the old cache.

        Serializes fully in memory first (NumPy-safe, NaN rejected), writes
        a temp file in the same directory, fsyncs, then os.replace()s it
        over the cache. Any failure removes the temp file, leaves the
        previous cache byte-identical, and raises.
        """
        try:
            payload = json.dumps(
                to_json_safe(self._fields_registry),
                indent=2, ensure_ascii=False, allow_nan=False,
            )
        except (TypeError, ValueError) as exc:
            raise FieldMemoryPersistenceError(f"field memory is not JSON-serializable: {exc}") from exc

        directory = os.path.dirname(self._cache_path) or "."
        tmp_path = None
        try:
            os.makedirs(directory, exist_ok=True)
            fd, tmp_path = tempfile.mkstemp(
                dir=directory, prefix=".field_memory_", suffix=".tmp"
            )
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(payload)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_path, self._cache_path)
            tmp_path = None
        except OSError as exc:
            raise FieldMemoryPersistenceError(
                f"could not persist field memory cache to {self._cache_path}: {exc}"
            ) from exc
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    def _commit(self, field_id: str, record: Dict[str, Any]) -> None:
        """Store a record and persist; roll back memory if the save fails."""
        previous = self._fields_registry.get(field_id)
        self._fields_registry[field_id] = record
        try:
            self._save_to_storage()
        except FieldMemoryPersistenceError:
            if previous is None:
                self._fields_registry.pop(field_id, None)
            else:
                self._fields_registry[field_id] = previous
            raise

    # -- reads ---------------------------------------------------------------
    def get_field(self, field_id: str) -> Optional[Dict[str, Any]]:
        """Return a deep copy of the field record, or None if absent/invalid."""
        if not _is_valid_field_id(field_id):
            return None
        with self._lock:
            record = self._fields_registry.get(field_id)
            return copy.deepcopy(record) if record is not None else None

    # -- writes --------------------------------------------------------------
    def register_or_update_field(
        self,
        field_id: str,
        polygon_coords: Sequence[Sequence[float]],
        area_feddan: float,
        soil_type: Optional[str] = None,
        sand_pct: Optional[float] = None,
        clay_pct: Optional[float] = None,
        soc_g_kg: Optional[float] = None,
        srtm_slope_pct: Optional[float] = None,
        twi: Optional[float] = None,
        grace_anomaly_cm_yr: Optional[float] = None,
        current_ec_dsm: Optional[float] = None,
        hardpan_detected: Optional[bool] = None,
        theta_carryover_frac: Optional[float] = None,
        residual_n_kg_ha: Optional[float] = None,
        drought_freq_ratio: Optional[float] = None,
        mean_temp_anomaly_c: Optional[float] = None,
        wind_speed_mean_ms: Optional[float] = None,
        gdd_seasonal_sum: Optional[float] = None,
        mean_esi: Optional[float] = None,
        flash_drought_count_3yr: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Create/update a field record from caller inputs + labelled defaults.

        Omitted optional inputs resolve to ASSUMPTION_DEFAULTS and are
        labelled "assumption_default" in input_provenance; they are not
        fetched from SoilGrids (soil), SRTM (slope/TWI) or GRACE-FO
        (groundwater anomaly). Existing sourced history is preserved;
        no synthetic history is created.
        """
        field_id = validate_field_id(field_id)
        polygon = _validate_polygon(polygon_coords)
        area_feddan = _require_finite("area_feddan", area_feddan, 1e-9, 1e7)

        supplied = {
            "soil_type": soil_type, "sand_pct": sand_pct, "clay_pct": clay_pct,
            "soc_g_kg": soc_g_kg, "srtm_slope_pct": srtm_slope_pct, "twi": twi,
            "grace_anomaly_cm_yr": grace_anomaly_cm_yr,
            "current_ec_dsm": current_ec_dsm, "hardpan_detected": hardpan_detected,
            "theta_carryover_frac": theta_carryover_frac,
            "residual_n_kg_ha": residual_n_kg_ha,
            "drought_freq_ratio": drought_freq_ratio,
            "mean_temp_anomaly_c": mean_temp_anomaly_c,
            "wind_speed_mean_ms": wind_speed_mean_ms,
            "gdd_seasonal_sum": gdd_seasonal_sum, "mean_esi": mean_esi,
            "flash_drought_count_3yr": flash_drought_count_3yr,
        }
        values: Dict[str, Any] = {}
        provenance: Dict[str, Any] = {}
        for name, value in supplied.items():
            if value is None:
                values[name] = ASSUMPTION_DEFAULTS[name]
                provenance[name] = {"source": "assumption_default", "dataset": None}
            else:
                values[name] = value
                provenance[name] = {"source": "caller_supplied", "dataset": None}

        values["sand_pct"] = _require_finite("sand_pct", values["sand_pct"], 0.0, 100.0)
        values["clay_pct"] = _require_finite("clay_pct", values["clay_pct"], 0.0, 100.0)
        values["soc_g_kg"] = _require_finite("soc_g_kg", values["soc_g_kg"], 0.0, 200.0)
        values["srtm_slope_pct"] = _require_finite("srtm_slope_pct", values["srtm_slope_pct"], 0.0, 200.0)
        values["twi"] = _require_finite("twi", values["twi"], -10.0, 30.0)
        values["grace_anomaly_cm_yr"] = _require_finite(
            "grace_anomaly_cm_yr", values["grace_anomaly_cm_yr"], -50.0, 50.0)
        values["current_ec_dsm"] = _require_finite("current_ec_dsm", values["current_ec_dsm"], 0.0, 60.0)
        values["theta_carryover_frac"] = _require_finite(
            "theta_carryover_frac", values["theta_carryover_frac"], 0.0, 1.0)
        values["residual_n_kg_ha"] = _require_finite(
            "residual_n_kg_ha", values["residual_n_kg_ha"], 0.0, 1000.0)
        values["drought_freq_ratio"] = _require_finite(
            "drought_freq_ratio", values["drought_freq_ratio"], 0.0, 1.0)
        values["mean_temp_anomaly_c"] = _require_finite(
            "mean_temp_anomaly_c", values["mean_temp_anomaly_c"], -30.0, 30.0)
        values["wind_speed_mean_ms"] = _require_finite(
            "wind_speed_mean_ms", values["wind_speed_mean_ms"], 0.0, 60.0)
        values["gdd_seasonal_sum"] = _require_finite(
            "gdd_seasonal_sum", values["gdd_seasonal_sum"], 0.0, 10000.0)
        values["mean_esi"] = _require_finite("mean_esi", values["mean_esi"], 0.0, 2.0)
        flash = values["flash_drought_count_3yr"]
        if isinstance(flash, bool) or int(flash) != flash or not (0 <= int(flash) <= 100):
            raise ValueError(f"flash_drought_count_3yr must be an integer in [0, 100], got {flash!r}")
        values["flash_drought_count_3yr"] = int(flash)
        values["hardpan_detected"] = bool(values["hardpan_detected"])
        if not isinstance(values["soil_type"], str) or not values["soil_type"].strip():
            raise ValueError("soil_type must be a non-empty string")

        hydrology = calc_saxton_rawls_hydrology(
            sand_pct=values["sand_pct"], clay_pct=values["clay_pct"],
            soc_g_kg=values["soc_g_kg"],
        )
        state_vec = generate_16d_field_vector(
            theta_carryover_frac=values["theta_carryover_frac"],
            ec_salinity_dsm=values["current_ec_dsm"],
            hardpan_severity=0.85 if values["hardpan_detected"] else 0.0,
            residual_n_kg_ha=values["residual_n_kg_ha"],
            soc_g_kg=values["soc_g_kg"],
            drought_freq_ratio=values["drought_freq_ratio"],
            grace_gws_anomaly_cm_yr=values["grace_anomaly_cm_yr"],
            twi=values["twi"],
            clay_pct=values["clay_pct"],
            sand_pct=values["sand_pct"],
            mean_temp_anomaly_c=values["mean_temp_anomaly_c"],
            wind_speed_mean_ms=values["wind_speed_mean_ms"],
            gdd_seasonal_sum=values["gdd_seasonal_sum"],
            mean_esi=values["mean_esi"],
            flash_drought_count_3yr=values["flash_drought_count_3yr"],
            k_erodibility=hydrology["k_rusle"],
        )

        with self._lock:
            existing = self._fields_registry.get(field_id) or {}
            history = existing.get("history") or dict(_UNAVAILABLE_HISTORY)
            record = {
                "field_id": field_id,
                "data_kind": "field_record",
                "static_profile": {
                    "polygon_coords": polygon,
                    "area_feddan": area_feddan,
                    "area_ha": area_feddan * 0.42,
                    "soil_type": values["soil_type"],
                    "sand_pct": values["sand_pct"],
                    "clay_pct": values["clay_pct"],
                    "soc_g_kg": values["soc_g_kg"],
                    # Key names kept for compatibility; provenance below
                    # states plainly these were not fetched from SRTM/GRACE.
                    "srtm_slope_pct": values["srtm_slope_pct"],
                    "twi": values["twi"],
                    "grace_anomaly_cm_yr": values["grace_anomaly_cm_yr"],
                    "derived_hydrology": hydrology,
                },
                "input_provenance": provenance,
                "provenance_note": (
                    "Inputs are caller-supplied or labelled assumption "
                    "defaults. Nothing here was fetched from SoilGrids, "
                    "SRTM, or GRACE-FO."
                ),
                "history": copy.deepcopy(history),
                # Legacy key kept empty: the old 20-season synthetic
                # baseline is no longer generated or stored.
                "temporal_history_20seasons": [],
                "state_vector_16d": [float(v) for v in state_vec.tolist()],
                "last_updated_iso": datetime.now(timezone.utc).isoformat(),
            }
            self._commit(field_id, record)
            return copy.deepcopy(record)

    def find_top_k_analogues(
        self,
        query_vector: Sequence[float],
        k: int = 3,
        include_simulation_examples: bool = False,
    ) -> List[Dict[str, Any]]:
        """Return top-k analogues from a real library — which does not exist yet.

        By default this returns [] rather than dressing hand-written
        scenarios up as historical evidence. With
        include_simulation_examples=True it searches the labelled
        simulation scenarios for demonstration only; every result carries
        data_kind="simulation_example" and is_empirical=False.
        """
        query = np.asarray(query_vector, dtype=np.float64)
        if query.shape != (16,) or not np.all(np.isfinite(query)):
            raise ValueError("query_vector must be 16 finite numbers")
        if isinstance(k, bool) or int(k) != k or k < 0:
            raise ValueError(f"k must be a non-negative integer, got {k!r}")
        if not include_simulation_examples or k == 0:
            return []

        scored = []
        for example in SIMULATION_ANALOGUE_EXAMPLES:
            similarity = compute_hybrid_analogue_similarity(query, example["vector"])
            scored.append({
                "region_id": example["region_id"],
                "region_name_ar": example["region_name_ar"],
                "season_label": example["season_label"],
                "similarity_score": float(round(similarity, 4)),
                "data_kind": "simulation_example",
                "is_empirical": False,
                "source": None,
                "simulated_outcome": copy.deepcopy(example["simulated_outcome"]),
            })
        scored.sort(key=lambda item: item["similarity_score"], reverse=True)
        return scored[: int(k)]

    def ingest_5year_history(
        self,
        field_id: str,
        center_lat: float,
        center_lon: float,
        polygon_coords: Optional[Sequence[Sequence[float]]] = None,
        area_feddan: float = 15.0,
        soil_type: str = "clay_loam",
        irrigation_type: str = "drip",
        crop_category_preference: str = "all",
        primary_priority: str = "water",
        history_provider: Optional[HistoryProvider] = None,
    ) -> Dict[str, Any]:
        """Ingest historical seasons from a configured real source, or say so.

        Source resolution order: the history_provider argument, the
        provider given to the constructor, then the operator-supplied JSON
        file named by BLINKFARMS_HISTORY_SOURCE_FILE. A provider is
        called as provider(field_id, center_lat, center_lon) and must
        return seasons that each carry a non-empty "source" label.

        With no source configured (the default) nothing is fabricated,
        no existing record is overwritten, and the result is
        success=False / status="HISTORY_UNAVAILABLE". Coordinates and
        soil_type no longer conjure seasons out of formulas.
        """
        field_id = validate_field_id(field_id)
        center_lat = _require_finite("center_lat", center_lat, -90.0, 90.0)
        center_lon = _require_finite("center_lon", center_lon, -180.0, 180.0)
        area_feddan = _require_finite("area_feddan", area_feddan, 1e-9, 1e7)
        if polygon_coords is not None:
            _validate_polygon(polygon_coords)

        provider = history_provider or self._history_provider or _history_provider_from_env()
        existing = self.get_field(field_id)

        if provider is None:
            return {
                "success": False,
                "field_id": field_id,
                "status": "HISTORY_UNAVAILABLE",
                "message_ar": "لا يوجد مصدر تاريخي حقيقي مُهيأ لهذا الحقل؛ لم يتم إنشاء أو تخزين أي تاريخ تركيبي.",
                "message_en": "No real historical source is configured for this field; "
                              "no synthetic history was created or stored.",
                "history": (existing or {}).get("history") or dict(_UNAVAILABLE_HISTORY),
                "five_year_summary": None,
                "dynamic_seasons_history": [],
                "state_vector_16d": (existing or {}).get("state_vector_16d"),
                "top_analogues": [],
                "derived_hydrology": ((existing or {}).get("static_profile") or {}).get("derived_hydrology"),
            }

        try:
            seasons = _validate_history_seasons(provider(field_id, center_lat, center_lon))
        except Exception as exc:
            return {
                "success": False,
                "field_id": field_id,
                "status": "HISTORY_SOURCE_ERROR",
                "message_ar": "فشل جلب التاريخ من المصدر المُهيأ؛ لم يتم تخزين أي بيانات بديلة.",
                "message_en": f"Configured history source failed; nothing was stored: {exc}",
                "history": (existing or {}).get("history") or dict(_UNAVAILABLE_HISTORY),
                "five_year_summary": None,
                "dynamic_seasons_history": [],
                "state_vector_16d": (existing or {}).get("state_vector_16d"),
                "top_analogues": [],
                "derived_hydrology": ((existing or {}).get("static_profile") or {}).get("derived_hydrology"),
            }

        sources = sorted({season["source"] for season in seasons})
        summary: Dict[str, Any] = {
            "seasons_count": len(seasons),
            "sources": sources,
        }
        for numeric_key in ("gdd_sum", "precipitation_mm", "mean_esi", "flash_drought_count"):
            present = [
                float(s[numeric_key]) for s in seasons
                if isinstance(s.get(numeric_key), (int, float))
                and not isinstance(s.get(numeric_key), bool)
                and math.isfinite(float(s[numeric_key]))
            ]
            if present:
                summary[f"mean_{numeric_key}"] = round(sum(present) / len(present), 3)
                summary[f"{numeric_key}_seasons_reported"] = len(present)

        if existing is None:
            # Register first so the record always has a full profile and
            # state vector; omitted inputs stay labelled assumptions and
            # the polygon is the caller's, or just the caller-supplied
            # centre point (no invented bounding box).
            self.register_or_update_field(
                field_id=field_id,
                polygon_coords=polygon_coords or [[center_lat, center_lon]],
                area_feddan=area_feddan,
                soil_type=soil_type,
            )

        with self._lock:
            record = copy.deepcopy(self._fields_registry[field_id])
            profile = record.setdefault("static_profile", {})
            profile.setdefault("center_coords", {"lat": center_lat, "lon": center_lon})
            profile.setdefault("irrigation_type", irrigation_type)
            profile.setdefault("crop_category_preference", crop_category_preference)
            profile.setdefault("primary_priority", primary_priority)
            record["history"] = {
                "status": "available",
                "seasons": seasons,
                "source": sources[0] if len(sources) == 1 else sources,
                "ingested_at_utc": datetime.now(timezone.utc).isoformat(),
            }
            record["temporal_history_20seasons"] = []
            record["last_updated_iso"] = datetime.now(timezone.utc).isoformat()
            self._commit(field_id, record)
            stored = copy.deepcopy(record)

        return {
            "success": True,
            "field_id": field_id,
            "status": "HISTORY_INGESTED_FROM_SOURCE",
            "message_ar": f"تم استيراد {len(seasons)} موسمًا من مصدر مُهيأ وتخزينها للحقل '{field_id}'.",
            "message_en": f"Ingested {len(seasons)} sourced season(s) for '{field_id}'.",
            "history": stored["history"],
            "five_year_summary": summary,
            "dynamic_seasons_history": seasons,
            "state_vector_16d": stored.get("state_vector_16d"),
            "top_analogues": [],
            "derived_hydrology": (stored.get("static_profile") or {}).get("derived_hydrology"),
        }


# Global singleton for in-process use. Construction only reads the local
# cache (if any); it performs no network access and fabricates nothing.
GLOBAL_FIELD_MEMORY_STORE = FieldMemoryStore()
