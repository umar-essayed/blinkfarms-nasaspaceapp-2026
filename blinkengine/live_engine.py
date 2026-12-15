# BlinkEngine — live-input recommendations (ET/ESI/irrigation/alerts/spray).
# Pure computation over a live_inputs bundle. Every recommendation carries
# status ok|degraded|unavailable, inputs_used, assumptions, limitations and
# missing_reason when null. Thresholds below are declared uncalibrated
# heuristics, not validated agronomic limits. See docs/LIVE_DATA_CONTRACT.md.
import math
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from agronomy import M3_PER_MM_FEDDAN, assess_soil_water, kc_at_dap
from delta_calibration import delta_kc_at_dap, soil_limits_plausibility
from field_memory_store import calc_saxton_rawls_hydrology
from master_crop_database import get_crop
from models import (
    calc_actual_eta, calc_esi, calc_fc,
    calc_pt_jpl_constraints, calc_pt_jpl_fluxes, check_flash_drought_alert,
)

# Declared uncalibrated spray heuristics (label governs in reality):
# sustained wind <= 4.2 m/s (~15 km/h) AND gusts <= 7.0 m/s; a window with
# 9 m/s gusts is not a spray window however calm the mean wind looks.
SPRAY_MAX_WIND_MS = 4.2
SPRAY_MAX_GUST_MS = 7.0
SPRAY_MAX_TEMP_C = 34.0
SPRAY_MAX_PRECIP_MM_H = 0.1
# Open-Meteo modelled moisture profile depth (0-81 cm weighted layers).
THETA_PROFILE_DEPTH_M = 0.81
SOIL_REW_DROP_7D_ALERT = -0.15   # relative-extractable-water drop, NOT ESI
# Declared, uncalibrated REW bands for the irrigation urgency word. REW is a
# modelled fraction, so these bands schedule attention, not a diagnosis.
REW_IRRIGATE_SOON_BELOW = 0.30
REW_PLAN_BELOW = 0.50
# ESI/NDVI declared bounds (uncalibrated): satellite NDVI older than
# NDVI_MAX_AGE_DAYS must not drive today's ESI; 11..20 d is degraded.
# ESI bands follow models.calc_esi docstring (<0.40 severe, >=0.75 low
# stress) and are interpretation only. Bounded decision effect: a severe
# ESI from fresh (<=10 d), well-covered (>=50%) polygon NDVI may escalate
# urgency ONE step on_schedule -> plan_irrigation. It never escalates to
# irrigate_soon, never de-escalates, and never changes the depth in mm.
NDVI_MAX_AGE_DAYS = 20
NDVI_FRESH_AGE_DAYS = 10
ESI_SEVERE_BELOW = 0.40
ESI_LOW_STRESS_AT = 0.75
ESI_ESCALATION_MIN_COVERAGE_PCT = 50.0
HEAT_ALERT_TMAX_C = 38.0
HEAVY_RAIN_24H_MM = 10.0
ALBEDO = 0.23
FEDDAN_M3_PER_MM = M3_PER_MM_FEDDAN  # 1 mm over 1 feddan (4200.83 m2)


def _val(bundle, name):
    rec = (bundle.get("inputs") or {}).get(name) or {}
    return rec.get("value")


def _degraded(bundle, names):
    return any(((bundle.get("inputs") or {}).get(n) or {}).get("is_degraded") for n in names)


def _rec(value, unit, status, inputs_used, limitations, assumptions=None, missing_reason=None, **extra):
    out = {
        "value": value, "unit": unit, "status": status,
        "inputs_used": inputs_used, "assumptions": assumptions or [],
        "limitations": limitations, "missing_reason": missing_reason,
    }
    out.update(extra)
    return out


def compute_live_recommendations(bundle: Dict[str, Any], params: Optional[Dict[str, Any]] = None,
                                 now: Optional[datetime] = None) -> Dict[str, Any]:
    p = params or {}
    now = now or datetime.now(timezone.utc)
    theta = _val(bundle, "theta_root_0_81_m3m3")
    theta_7d = _val(bundle, "theta_root_7d_ago_m3m3")
    theta_fc = _val(bundle, "theta_fc_soilgrids_m3m3")
    theta_wp = _val(bundle, "theta_wp_soilgrids_m3m3")
    et0_om = _val(bundle, "et0_today_mm_day")
    et0_nasa = _val(bundle, "nasa_et0_mm_day")
    t_air, rh = _val(bundle, "t_air_c"), _val(bundle, "rh_pct")
    wind, sw = _val(bundle, "wind_speed_10m_ms"), _val(bundle, "shortwave_radiation_wm2")
    precip24 = _val(bundle, "precip_forecast_next_24h_mm")

    # --- ET0: Open-Meteo FAO-56 today; NASA delayed only as degraded fallback
    if et0_om is not None:
        et0 = _rec(round(et0_om, 2), "mm/day",
                   "degraded" if _degraded(bundle, ["et0_today_mm_day"]) else "ok",
                   ["et0_today_mm_day"],
                   ["Gridded model ET0 for today (part forecast), not a lysimeter/station measurement.",
                    "Reference surface (grass), not this crop: crop ET needs a stage Kc."],
                   method="Open-Meteo FAO-56 Penman-Monteith from model inputs",
                   alternative_delayed={"value": et0_nasa, "unit": "mm/day",
                                        "source": "NASA POWER daily (delayed)",
                                        "observation": bundle.get("nasa_observation")})
        et0_val = et0_om
    elif et0_nasa is not None:
        et0 = _rec(round(et0_nasa, 2), "mm/day", "degraded", ["nasa_et0_mm_day"],
                   ["Open-Meteo ET0 unavailable; this is delayed NASA POWER daily ET0, not today's weather."],
                   method="FAO-56 from delayed NASA POWER observation",
                   alternative_delayed=None)
        et0_val = et0_nasa
    else:
        et0 = _rec(None, "mm/day", "unavailable", [],
                   ["No ET0 without a weather source; none invented."],
                   missing_reason="Open-Meteo et0_today and NASA POWER ET0 both unavailable",
                   method=None, alternative_delayed=None)
        et0_val = None

    # ETc = Kc x ET0. Kc from caller, or from the catalog FAO-56 stage curve
    # when crop + planting date / days-after-planting are supplied. Without
    # a growth stage there is no ETc number (a season-average Kc would
    # misstate daily demand by 2-3x between initial and mid-season).
    kc = p.get("kc")
    kc_info = None
    crop = get_crop(p["crop_id"]) if p.get("crop_id") else None
    dap = p.get("days_after_planting")
    if dap is None and p.get("planting_date"):
        try:
            planted = datetime.fromisoformat(str(p["planting_date"])).date()
            dap = (now.date() - planted).days
        except ValueError:
            dap = None
    if kc is None and crop is not None and dap is not None and dap >= 0:
        # R14: crops with a published Egyptian field calibration (wheat,
        # Sakha energy-balance study) use the local Kc range midpoint;
        # every other crop keeps the catalog estimate, labelled as such.
        kc_info = delta_kc_at_dap(crop, dap) or kc_at_dap(crop, dap)
        kc = kc_info["kc"]
    etc_val = None
    if et0_val is not None and kc is not None:
        if not (0.0 < float(kc) <= 2.0):
            etc = _rec(None, "mm/day", "unavailable", [],
                       ["Kc outside plausible range (0, 2]."],
                       missing_reason=f"kc {kc} outside (0, 2]")
        else:
            etc_val = et0_val * float(kc)
            etc = _rec(round(etc_val, 2), "mm/day", "degraded",
                       et0["inputs_used"],
                       [("ETc = Kc x modelled ET0; Kc magnitude is the "
                         "published North Delta wheat calibration "
                         "(Saffan et al. 2025, Sakha, 3 seasons) on the "
                         "FAO-56 stage curve with catalog stage lengths; "
                         "not measured for this field/variety."
                         if kc_info and kc_info.get("kc_range") else
                         "ETc = Kc x modelled ET0; Kc is a catalog estimate on the "
                         "FAO-56 stage curve, not measured for this field/variety "
                         "and not locally calibrated.")]
                       + (["Crop is past its catalog season length; Kc_end used. "
                           "Check planting date / harvest status."]
                          if kc_info and kc_info["past_maturity"] else []),
                       assumptions=[{"name": "kc", "value": kc,
                                     "source": kc_info["kc_source"] if kc_info else "caller_supplied"}]
                       + ([{"name": "kc_published_range",
                            "value": kc_info["kc_range"],
                            "source": kc_info["kc_reference"]}]
                          if kc_info and kc_info.get("kc_range") else [])
                       + ([{"name": "growth_stage", "value": kc_info["stage"],
                            "source": "planting_date_and_catalog_stage_days"},
                           {"name": "days_after_planting", "value": dap,
                            "source": "caller_supplied_planting_date"}] if kc_info else []),
                       kc=kc, growth_stage=kc_info["stage"] if kc_info else None,
                       days_after_planting=dap)
    else:
        etc = _rec(None, "mm/day", "unavailable", [],
                   ["ETc = Kc x ET0 needs the crop's current growth stage "
                    "(planting date) or a caller-supplied Kc."],
                   missing_reason=("kc not supplied and crop_id+planting_date not supplied "
                                   "(current growth stage unknown)") if et0_val is not None else "ET0 unavailable",
                   kc=None, growth_stage=None, days_after_planting=dap)

    # --- Soil water status / relative extractable water (NOT ESI)
    rew_raw = rew = None
    soil_reasons = []
    if theta is not None and theta_fc is not None and theta_wp is not None and theta_fc > theta_wp:
        rew_raw = (theta - theta_wp) / (theta_fc - theta_wp)
        rew = min(1.0, max(0.0, rew_raw))
        if not 0.0 <= rew_raw <= 1.0:
            soil_reasons.append(
                "model theta lies outside SoilGrids [wilting point, field capacity]: "
                "cross-source model disagreement, treat absolute values with caution")
    soil_status = _rec(
        round(rew, 3) if rew is not None else None, "fraction of extractable water (0-1)",
        "unavailable" if rew is None else ("degraded" if soil_reasons or _degraded(
            bundle, ["theta_root_0_81_m3m3", "theta_fc_soilgrids_m3m3", "theta_wp_soilgrids_m3m3"]) else "ok"),
        ["theta_root_0_81_m3m3", "theta_fc_soilgrids_m3m3", "theta_wp_soilgrids_m3m3"] if rew is not None else [],
        ["REW mixes Open-Meteo modelled moisture with SoilGrids map hydraulic limits; "
         "neither is measured in this field. REW is not ESI and not a stress diagnosis."] + soil_reasons,
        missing_reason=None if rew is not None else "theta_root, theta_fc or theta_wp unavailable",
        theta_root_m3m3=theta, theta_fc_m3m3=theta_fc, theta_wp_m3m3=theta_wp,
        rew_raw_unclipped=round(rew_raw, 3) if rew_raw is not None else None)

    # --- Irrigation urgency word from REW bands (declared, uncalibrated).
    # Null when REW is null: no urgency is invented from missing moisture.
    if rew is None:
        urgency = None
    elif rew < REW_IRRIGATE_SOON_BELOW:
        urgency = "irrigate_soon"
    elif rew < REW_PLAN_BELOW:
        urgency = "plan_irrigation"
    else:
        urgency = "on_schedule"
    urgency_note = (
        "Urgency word from modelled REW bands "
        f"(<{REW_IRRIGATE_SOON_BELOW} irrigate_soon, <{REW_PLAN_BELOW} plan_irrigation); "
        "declared and uncalibrated, not a stress diagnosis.")

    # --- Irrigation depth: physically bounded assessment (agronomy.py).
    # Root cause of the old >120 mm depths: Open-Meteo theta (its own land
    # model) compared against SoilGrids FC/WP, then extrapolated over a
    # 1.2-1.3 m root zone although theta is known only for 0-81 cm, with no
    # TAW/RAW bound. Now: basis = min(root, 0.81 m profile), single depth
    # <= RAW <= TAW (flagged), severe source conflict => urgency only.
    z_r, eff, area = p.get("z_r_m"), p.get("irrigation_efficiency"), p.get("area_feddan")
    if theta is not None and theta_fc is not None and theta_wp is not None and z_r:
        # Independent Saxton-Rawls cross-check from SoilGrids texture.
        fc_alt = wp_alt = None
        clay, sand, soc = (_val(bundle, "soil_clay_pct"), _val(bundle, "soil_sand_pct"),
                           _val(bundle, "soil_soc_g_kg"))
        if clay is not None and sand is not None and clay + sand <= 100.0:
            try:
                sr = calc_saxton_rawls_hydrology(sand, clay, soc if soc is not None else 8.0)
                fc_alt, wp_alt = sr["theta_fc"], sr["theta_wp"]
            except ValueError:
                fc_alt = wp_alt = None
        p_table = p.get("p_depletion") or (crop["depletion_p"] if crop else None)
        assess = assess_soil_water(
            theta, theta_fc, theta_wp, float(z_r),
            p_table=float(p_table) if p_table is not None else None,
            etc_mm_day=etc_val, efficiency=float(eff) if eff else None,
            theta_profile_depth_m=THETA_PROFILE_DEPTH_M,
            theta_fc_alt=fc_alt, theta_wp_alt=wp_alt,
            field_measurement=p.get("field_measurement"), now=now,
            clay_pct=float(clay) if clay is not None else None)
        net_mm = assess["recommended_net_mm"]
        gross_mm = assess["recommended_gross_mm"]
        depth = gross_mm if gross_mm is not None else net_mm
        severe = assess["conflict_level"] == "severe"
        # A field measurement corrects theta, so urgency/REW follow the
        # effective theta, not the raw modelled one.
        if assess["calibration"] == "field_measurement_applied":
            urgency = {"irrigate_soon": "irrigate_soon",
                       "plan_irrigation": "plan_irrigation",
                       "on_schedule": "on_schedule"}[assess["urgency"]]
            rew = assess["rew"]
            soil_status["value"] = assess["rew"]
            soil_status["theta_effective_m3m3"] = assess["theta_effective_m3m3"]
            soil_status["limitations"] = soil_status["limitations"] + [
                "REW uses the field-measurement-corrected theta; the raw "
                "modelled theta is in theta_root_m3m3."]
        depth_range = assess["depth_range_mm"]
        # Range follows the shown depth: gross range when gross is shown.
        shown_range = (assess["gross_depth_range_mm"]
                       if gross_mm is not None and assess["gross_depth_range_mm"]
                       else depth_range)
        volume_range_feddan = None
        volume_range_total = None
        if shown_range is not None:
            volume_range_feddan = {
                "low_m3": round(shown_range["low_mm"] * FEDDAN_M3_PER_MM, 1),
                "high_m3": round(shown_range["high_mm"] * FEDDAN_M3_PER_MM, 1),
            }
            if area:
                volume_range_total = {
                    "low_m3": round(volume_range_feddan["low_m3"] * float(area), 1),
                    "high_m3": round(volume_range_feddan["high_m3"] * float(area), 1),
                }
        calibration_note = {
            "uncalibrated_model": (
                "Uncalibrated model: no field measurement for this field; "
                "the depth is a model/map estimate with a declared "
                "sensitivity range, not a field-verified dose."),
            "field_measurement_applied": (
                "Corrected by the user's dated field measurement "
                "(declared age-decaying weight); probe/entry error is "
                "unknown and not in the range."),
            "field_measurement_stale": (
                "Stored field measurement is stale/unusable and was NOT "
                "applied; this is the uncalibrated model estimate."),
        }[assess["calibration"]]
        irr = _rec(round(depth, 1) if depth is not None else None, "mm",
                   "degraded",
                   ["theta_root_0_81_m3m3", "theta_fc_soilgrids_m3m3",
                    "theta_wp_soilgrids_m3m3"],
                   ["Depth from modelled moisture vs SoilGrids map limits; neither is "
                    "measured in this field — verify moisture before irrigating. "
                    "Single-application depth is bounded by RAW/TAW (FAO-56); the "
                    "uncapped refill-to-field-capacity diagnostic is reported separately.",
                    "Forecast rain is reported separately and NOT subtracted (effective-rain "
                    "fraction unknown); leaching requirement for salinity is not included "
                    "without irrigation-water EC.",
                    "No canal quota, pump capacity or scheduling constraint is modelled."]
                   + assess["conflict_reasons"]
                   + [calibration_note]
                   + (["Net depth only: application efficiency not supplied."] if eff is None else [])
                   + [urgency_note],
                   missing_reason=("severe cross-source soil conflict: urgency only, "
                                   "verify soil moisture in the field before irrigating")
                   if severe else None,
                   assumptions=[{"name": "z_r_m", "value": z_r, "source": p.get("z_r_source", "caller_supplied")},
                                {"name": "theta_profile_depth_m", "value": THETA_PROFILE_DEPTH_M,
                                 "source": "open_meteo_soil_layers_0_81cm"}]
                   + ([{"name": "p_depletion", "value": p_table,
                        "source": "catalog_estimate" if crop else "caller_supplied"}]
                      if p_table is not None else
                      [{"name": "p_depletion", "value": None,
                        "source": "unknown_no_crop; RAW bound unavailable, TAW bound applied"}])
                   + ([{"name": "irrigation_efficiency", "value": eff, "source": "caller_supplied"}] if eff else []),
                   net_depth_mm=net_mm,
                   gross_depth_mm=gross_mm,
                   refill_to_fc_mm=assess["refill_to_fc_mm"],
                   taw_mm=assess["taw_mm"], raw_mm=assess["raw_mm"],
                   depletion_mm=assess["depletion_mm"],
                   basis_depth_m=assess["basis_depth_m"],
                   capped_by_raw=assess["capped_by_raw"],
                   conflict_level=assess["conflict_level"],
                   decision=assess["decision"],
                   alt_soil_limits=assess["alt_soil_limits"],
                   depth_range_mm=shown_range,
                   net_depth_range_mm=depth_range,
                   volume_range_per_feddan_m3=volume_range_feddan,
                   volume_range_total_m3=volume_range_total,
                   split_application=assess["split_application"],
                   saturation_warning=assess["saturation_warning"],
                   calibration=assess["calibration"],
                   field_measurement=assess["field_measurement"],
                   theta_effective_m3m3=assess["theta_effective_m3m3"],
                   method_max_mm=assess["method_max_mm"],
                   method_max_reason=assess["method_max_reason"],
                   volume_per_feddan_m3=round(depth * FEDDAN_M3_PER_MM, 1) if depth is not None else None,
                   volume_total_m3=round(depth * FEDDAN_M3_PER_MM * float(area), 1)
                   if (depth is not None and area) else None,
                   urgency=urgency, urgency_basis_rew=round(rew, 3) if rew is not None else None,
                   urgency_escalated_by_esi=False,
                   days_of_etc_in_depth=(round(depth / etc_val, 1)
                                         if depth is not None and etc_val else None),
                   precip_forecast_next_24h_mm=precip24)
    else:
        missing = [n for n, v in [("theta_root", theta), ("theta_fc", theta_fc),
                                  ("theta_wp", theta_wp), ("z_r_m", z_r)] if v is None]
        irr = _rec(None, "mm", "unavailable", [],
                   ["No irrigation depth without moisture, field capacity, wilting "
                    "point and root depth."],
                   missing_reason=f"missing inputs: {', '.join(missing)}",
                   net_depth_mm=None, gross_depth_mm=None, refill_to_fc_mm=None,
                   taw_mm=None, raw_mm=None, depletion_mm=None, basis_depth_m=None,
                   capped_by_raw=False, conflict_level=None, decision=None,
                   alt_soil_limits=None,
                   depth_range_mm=None, net_depth_range_mm=None,
                   volume_range_per_feddan_m3=None, volume_range_total_m3=None,
                   split_application=None, saturation_warning=False,
                   calibration="uncalibrated_model",
                   field_measurement=None, theta_effective_m3m3=None,
                   method_max_mm=None,
                   method_max_reason="unavailable: no depth computed",
                   volume_per_feddan_m3=None,
                   volume_total_m3=None, urgency=urgency, urgency_escalated_by_esi=False,
                   urgency_basis_rew=round(rew, 3) if rew is not None else None,
                   precip_forecast_next_24h_mm=precip24)

    # --- ESI via PT-JPL: satellite polygon/point NDVI (live_data, with
    # scene provenance in params.ndvi_meta) or caller NDVI + daytime
    # radiation. Stale/extreme NDVI never drives ESI; see bounds above.
    ndvi = p.get("ndvi")
    ndvi_meta = p.get("ndvi_meta") or {}
    ndvi_basis = ndvi_meta.get("basis") or ("caller_supplied" if ndvi is not None else None)
    ndvi_age = ndvi_meta.get("age_days")
    ndvi_coverage = ndvi_meta.get("coverage_pct")
    esi_val = eta_val = None
    esi_extra = {
        "eta_mm_day": None,
        "ndvi_used": round(float(ndvi), 4) if isinstance(ndvi, (int, float)) else None,
        "ndvi_basis": ndvi_basis,
        "ndvi_scene_datetime": ndvi_meta.get("scene_datetime"),
        "ndvi_age_days": ndvi_age,
        "ndvi_coverage_pct": ndvi_coverage,
        "ndvi_samples_valid": ndvi_meta.get("samples_valid"),
        "interpretation": None,
        "decision_effect": "none",
    }

    def _esi_unavailable(limitations, missing_reason):
        return _rec(None, "ratio ETa/PET (0-1)", "unavailable", [],
                    limitations, missing_reason=missing_reason, **esi_extra)

    if ndvi is None:
        esi = _esi_unavailable(
            ["No NDVI value reached the engine (no usable satellite scene or "
             "caller NDVI). Soil REW above is not a substitute ESI."],
            p.get("ndvi_unavailable_reason")
            or "ndvi not supplied and satellite NDVI unavailable")
    elif not isinstance(ndvi, (int, float)) or not math.isfinite(float(ndvi)) \
            or float(ndvi) > 0.95:
        esi = _esi_unavailable(
            ["NDVI outside the plausible vegetation range (0, 0.95] is not "
             "fed to PT-JPL; it indicates a bad pixel/scene, not a super crop."],
            f"ndvi {ndvi!r} outside (0, 0.95]")
    elif float(ndvi) <= 0:
        esi = _esi_unavailable(
            ["PT-JPL vegetation constraints need NDVI > 0 (bare soil/water "
             "has no canopy stress to estimate)."],
            "ndvi <= 0")
    elif isinstance(ndvi_age, (int, float)) and ndvi_age > NDVI_MAX_AGE_DAYS:
        esi = _esi_unavailable(
            [f"Satellite NDVI is {ndvi_age} days old (scene "
             f"{ndvi_meta.get('scene_datetime')}); canopy state that old must "
             "not drive today's ESI."],
            f"ndvi scene age {ndvi_age}d exceeds {NDVI_MAX_AGE_DAYS}d bound")
    elif None in (t_air, rh, theta, theta_fc, theta_wp) or et0_val is None or sw is None:
        esi = _esi_unavailable(
            ["PT-JPL needs live t_air/rh/theta, SoilGrids fc/wp, ET0 and radiation."],
            "one or more live PT-JPL inputs unavailable (see inputs)")
    elif sw <= 20.0:
        esi = _rec(None, "ratio ETa/PET (0-1)", "unavailable",
                   ["shortwave_radiation_wm2"],
                   ["Instantaneous PT-JPL ESI at night/low radiation is not meaningful."],
                   missing_reason=f"shortwave radiation {sw} W/m2 <= 20 (night/low sun); retry in daytime",
                   **esi_extra)
    else:
        r_net = (1.0 - ALBEDO) * sw
        cons = calc_pt_jpl_constraints(
            t_air=t_air, rh=rh / 100.0, f_apar=float(ndvi),
            f_ipar=min(1.0, float(ndvi) * 1.05), t_opt=float(p.get("t_opt_c") or 26.0),
            theta_root=theta, theta_fc=theta_fc, theta_wp=theta_wp)
        fluxes = calc_pt_jpl_fluxes(r_net=r_net, fc=calc_fc(ndvi=float(ndvi)), constraints=cons)
        _, eta_val = calc_actual_eta(fluxes["le_c"], le_soil=fluxes["le_s"])
        esi_val = calc_esi(eta_val, et0_val)
        interpretation = ("severe_stress" if esi_val < ESI_SEVERE_BELOW
                          else "low_stress" if esi_val >= ESI_LOW_STRESS_AT
                          else "moderate_stress")
        esi_limitations = [
            "PT-JPL-inspired estimate, not a satellite ESI product. R_net "
            "approximated as (1-albedo)x shortwave (longwave omitted); "
            "instantaneous ETa rate divided by daily ET0.",
            f"Interpretation band '{interpretation}' uses declared "
            f"uncalibrated thresholds (<{ESI_SEVERE_BELOW} severe, "
            f">={ESI_LOW_STRESS_AT} low stress); it schedules attention, "
            "it is not a stress diagnosis.",
        ]
        if ndvi_basis == "caller_supplied":
            esi_limitations.append(
                "NDVI is caller-supplied with caller provenance; its age and "
                "spatial basis are unknown to the engine.")
        elif ndvi_basis == "point_fallback":
            esi_limitations.append(
                "NDVI is the centre-point pixel only (polygon sampling had "
                "too few valid samples), not a field mean.")
        elif ndvi_basis == "point":
            esi_limitations.append(
                "NDVI is a single centre-point pixel, not a field mean.")
        if isinstance(ndvi_age, (int, float)) and ndvi_age > NDVI_FRESH_AGE_DAYS:
            esi_limitations.append(
                f"NDVI scene is {ndvi_age} days old; canopy may have changed since.")
        if isinstance(ndvi_coverage, (int, float)) and ndvi_coverage < 50.0:
            esi_limitations.append(
                f"Polygon NDVI coverage is {ndvi_coverage}% of samples; the "
                "mean may not represent the whole field.")
        if interpretation == "severe_stress" and rew is not None and rew >= REW_PLAN_BELOW:
            esi_limitations.append(
                "ESI reads severe while modelled soil REW reads adequate: "
                "cross-source disagreement, verify moisture/canopy in the field.")
        esi_extra.update({"eta_mm_day": round(eta_val, 2),
                          "interpretation": interpretation})
        esi = _rec(round(esi_val, 3), "ratio ETa/PET (0-1)", "degraded",
                   ["t_air_c", "rh_pct", "theta_root_0_81_m3m3", "theta_fc_soilgrids_m3m3",
                    "theta_wp_soilgrids_m3m3", "shortwave_radiation_wm2"] + et0["inputs_used"],
                   esi_limitations,
                   assumptions=[{"name": "ndvi", "value": ndvi,
                                 "source": ndvi_meta.get("source") or "caller_supplied"},
                                {"name": "ndvi_basis", "value": ndvi_basis,
                                 "source": "live_data" if ndvi_meta else "caller_supplied"},
                                {"name": "albedo", "value": ALBEDO, "source": "declared_assumption"},
                                {"name": "f_apar_equals_ndvi", "value": True, "source": "declared_approximation"}],
                   **esi_extra)

    # Bounded ESI decision effect (see bounds at top): one-step urgency
    # escalation only, from fresh well-covered polygon NDVI. Depth in mm
    # is never touched by ESI.
    if (esi_val is not None and esi_val < ESI_SEVERE_BELOW
            and irr.get("urgency") == "on_schedule"
            and ndvi_basis == "polygon_mean"
            and isinstance(ndvi_age, (int, float)) and ndvi_age <= NDVI_FRESH_AGE_DAYS
            and isinstance(ndvi_coverage, (int, float))
            and ndvi_coverage >= ESI_ESCALATION_MIN_COVERAGE_PCT):
        irr["urgency"] = "plan_irrigation"
        irr["urgency_escalated_by_esi"] = True
        irr["limitations"] = list(irr["limitations"]) + [
            f"Urgency escalated one step (on_schedule -> plan_irrigation) by "
            f"severe ESI {round(esi_val, 3)} from fresh polygon NDVI "
            f"(scene age {ndvi_age}d, coverage {ndvi_coverage}%); declared "
            "uncalibrated rule, depth unchanged."]
        esi["decision_effect"] = "urgency_escalated_on_schedule_to_plan_irrigation"

    # --- Alerts
    alerts: List[Dict[str, Any]] = []
    esi_prior, gdd, gdd_mat = p.get("esi_prior_7d"), p.get("gdd_accum"), p.get("gdd_maturity")
    if esi_val is not None and esi_prior is not None and gdd is not None and gdd_mat:
        active, delta = check_flash_drought_alert(esi_val, float(esi_prior),
                                                  gdd_accum=float(gdd), gdd_maturity=float(gdd_mat))
        alerts.append({"id": "flash_drought_esi", "active": bool(active),
                       "value": round(delta, 3), "unit": "delta ESI 7d", "threshold": -0.15,
                       "status": "degraded",
                       "limitations": ["Uncalibrated -0.15 threshold; prior ESI is caller-supplied."],
                       "missing_reason": None})
    else:
        alerts.append({"id": "flash_drought_esi", "active": None, "value": None,
                       "unit": "delta ESI 7d", "threshold": -0.15, "status": "unavailable",
                       "limitations": ["Needs current ESI, a real ESI from 7 days ago, and GDD inputs."],
                       "missing_reason": "current ESI and/or esi_prior_7d/GDD not available; none invented"})

    if theta is not None and theta_7d is not None and theta_fc and theta_wp and theta_fc > theta_wp:
        d_rew = (theta - theta_7d) / (theta_fc - theta_wp)
        alerts.append({"id": "soil_moisture_depletion_7d", "active": bool(d_rew <= SOIL_REW_DROP_7D_ALERT),
                       "value": round(d_rew, 3), "unit": "delta REW 7d",
                       "threshold": SOIL_REW_DROP_7D_ALERT, "status": "degraded",
                       "limitations": ["Modelled moisture trend vs SoilGrids limits; uncalibrated "
                                       "threshold; this is not an ESI flash-drought alert and has "
                                       "no validated lead time."],
                       "missing_reason": None})
    else:
        alerts.append({"id": "soil_moisture_depletion_7d", "active": None, "value": None,
                       "unit": "delta REW 7d", "threshold": SOIL_REW_DROP_7D_ALERT,
                       "status": "unavailable",
                       "limitations": ["Needs modelled theta now and 7 days ago plus fc/wp."],
                       "missing_reason": "theta now/7d-ago or SoilGrids fc/wp unavailable"})

    future_daily = [d for d in bundle.get("daily") or []
                    if d.get("date", "") >= now.date().isoformat() and d.get("t_max_c") is not None][:3]
    if future_daily:
        tmax3 = max(d["t_max_c"] for d in future_daily)
        alerts.append({"id": "heat_forecast_3d", "active": bool(tmax3 >= HEAT_ALERT_TMAX_C),
                       "value": tmax3, "unit": "degC forecast t_max (max of next 3 days)",
                       "threshold": HEAT_ALERT_TMAX_C, "status": "ok",
                       "limitations": ["Crop-independent declared threshold; heat sensitivity "
                                       "depends on crop/stage, not modelled."],
                       "missing_reason": None})
    else:
        alerts.append({"id": "heat_forecast_3d", "active": None, "value": None, "unit": "degC",
                       "threshold": HEAT_ALERT_TMAX_C, "status": "unavailable",
                       "limitations": ["Needs Open-Meteo daily forecast."],
                       "missing_reason": "daily forecast unavailable"})
    alerts.append({"id": "heavy_rain_forecast_24h",
                   "active": bool(precip24 >= HEAVY_RAIN_24H_MM) if precip24 is not None else None,
                   "value": precip24, "unit": "mm next 24h", "threshold": HEAVY_RAIN_24H_MM,
                   "status": "ok" if precip24 is not None else "unavailable",
                   "limitations": ["Declared threshold; forecast rain may not fall on this field."],
                   "missing_reason": None if precip24 is not None else "precipitation forecast unavailable"})

    # --- Spray windows from hourly forecast (no fixed slot)
    hourly = bundle.get("hourly") or []
    horizon = [h for h in hourly
               if now < datetime.fromisoformat(h["time"]) <= now + timedelta(hours=48)]
    windows, cur = [], []
    def flush():
        if cur:
            windows.append({
                "start": cur[0]["time"], "end": cur[-1]["time"], "hours": len(cur),
                "max_wind_ms": max(h["wind_speed_10m_ms"] for h in cur),
                "max_gust_ms": max([h["wind_gusts_10m_ms"] for h in cur
                                    if h.get("wind_gusts_10m_ms") is not None], default=None),
                "max_temp_c": max(h["t_air_c"] for h in cur),
                "total_precip_mm": round(sum(h["precip_mm"] or 0 for h in cur), 2)})
    for h in horizon:
        ok = (h.get("wind_speed_10m_ms") is not None and h["wind_speed_10m_ms"] <= SPRAY_MAX_WIND_MS
              and (h.get("wind_gusts_10m_ms") is None
                   or h["wind_gusts_10m_ms"] <= SPRAY_MAX_GUST_MS)
              and h.get("t_air_c") is not None and h["t_air_c"] <= SPRAY_MAX_TEMP_C
              and h.get("precip_mm") is not None and h["precip_mm"] <= SPRAY_MAX_PRECIP_MM_H
              # Daylight hours only when radiation is known: a 43-hour
              # "window" spanning two nights is not a spray window.
              and (h.get("shortwave_radiation_wm2") is None
                   or h["shortwave_radiation_wm2"] >= 10.0))
        if ok:
            cur.append(h)
        else:
            flush(); cur = []
    flush()
    safe_now = None
    precip_now = _val(bundle, "precip_current_mm")
    if wind is not None and t_air is not None and precip_now is not None:
        safe_now = bool(wind <= SPRAY_MAX_WIND_MS and t_air <= SPRAY_MAX_TEMP_C
                        and precip_now <= SPRAY_MAX_PRECIP_MM_H)
    spray = _rec(safe_now, "bool (safe now, heuristic)",
                 "unavailable" if not horizon and safe_now is None else "degraded",
                 ["wind_speed_10m_ms", "t_air_c", "precip_current_mm"],
                 ["Uncalibrated generic thresholds; the pesticide label, crop, droplet size, "
                  "inversion conditions and gusts govern real spraying. Forecast windows are "
                  "model output for the grid cell, not field measurement."],
                 assumptions=[{"name": "spray_thresholds",
                               "value": {"max_wind_ms": SPRAY_MAX_WIND_MS,
                                         "max_gust_ms": SPRAY_MAX_GUST_MS,
                                         "max_temp_c": SPRAY_MAX_TEMP_C,
                                         "max_precip_mm_h": SPRAY_MAX_PRECIP_MM_H},
                               "source": "uncalibrated_heuristic"}],
                 missing_reason=None if (horizon or safe_now is not None) else "hourly forecast unavailable",
                 windows_next_48h=windows)

    # --- VPD from current model t/rh
    if t_air is not None and rh is not None:
        es = 0.6108 * math.exp(17.27 * t_air / (t_air + 237.3))
        vpd = _rec(round(es * (1 - rh / 100.0), 3), "kPa", "degraded",
                   ["t_air_c", "rh_pct"],
                   ["Derived from modelled current temperature/humidity, not canopy measurement."])
    else:
        vpd = _rec(None, "kPa", "unavailable", [], ["Needs temperature and humidity."],
                   missing_reason="t_air_c or rh_pct unavailable")

    recs = {"et0": et0, "etc": etc, "soil_water_status_rew": soil_status,
            "irrigation": irr, "esi": esi, "spray": spray, "vpd": vpd}
    unavailable = [{"item": k, "reason": v["missing_reason"]}
                   for k, v in recs.items() if v["status"] == "unavailable"]
    unavailable += [{"item": f"alert:{a['id']}", "reason": a["missing_reason"]}
                    for a in alerts if a["status"] == "unavailable"]
    return {
        "generated_at_utc": now.isoformat(),
        "coordinates": bundle.get("coordinates"),
        "source_status": bundle.get("source_status"),
        "grid": bundle.get("grid"),
        "nasa_observation": bundle.get("nasa_observation"),
        "inputs": bundle.get("inputs"),
        "recommendations": recs,
        "alerts": alerts,
        "unavailable": unavailable,
        "global_limitations": [
            "All live values are gridded model/map estimates (Open-Meteo, SoilGrids) or "
            "delayed assimilation (NASA POWER); none is measured in this field.",
            "NDVI is a satellite sample mean/point pixel (basis and scene age in "
            "recommendations.esi); no SMAP/ECOSTRESS canopy ingestion is connected.",
            "Thresholds (spray, heat, rain, REW drop, delta-ESI) are declared and uncalibrated.",
            "Verify soil moisture and crop stage in the field before acting on irrigation/ESI.",
        ],
    }
