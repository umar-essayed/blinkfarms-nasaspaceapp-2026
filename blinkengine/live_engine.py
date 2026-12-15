# BlinkEngine — live-input recommendations (ET/ESI/irrigation/alerts/spray).
# Pure computation over a live_inputs bundle. Every recommendation carries
# status ok|degraded|unavailable, inputs_used, assumptions, limitations and
# missing_reason when null. Thresholds below are declared uncalibrated
# heuristics, not validated agronomic limits. See docs/LIVE_DATA_CONTRACT.md.
import math
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from models import (
    calc_actual_eta, calc_esi, calc_fc, calc_prescriptive_irrigation,
    calc_pt_jpl_constraints, calc_pt_jpl_fluxes, check_flash_drought_alert,
)

SPRAY_MAX_WIND_MS = 4.2
SPRAY_MAX_TEMP_C = 34.0
SPRAY_MAX_PRECIP_MM_H = 0.1
SOIL_REW_DROP_7D_ALERT = -0.15   # relative-extractable-water drop, NOT ESI
# Declared, uncalibrated REW bands for the irrigation urgency word. REW is a
# modelled fraction, so these bands schedule attention, not a diagnosis.
REW_IRRIGATE_SOON_BELOW = 0.30
REW_PLAN_BELOW = 0.50
HEAT_ALERT_TMAX_C = 38.0
HEAVY_RAIN_24H_MM = 10.0
ALBEDO = 0.23
FEDDAN_M3_PER_MM = 4.20083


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

    kc = p.get("kc")
    if et0_val is not None and kc is not None:
        etc = _rec(round(et0_val * float(kc), 2), "mm/day", "degraded",
                   et0["inputs_used"],
                   ["Kc supplied by caller; growth stage and Kc source are caller's responsibility."],
                   assumptions=[{"name": "kc", "value": kc, "source": "caller_supplied"}])
    else:
        etc = _rec(None, "mm/day", "unavailable", [],
                   ["ETc = Kc x ET0 needs the crop's current-stage Kc."],
                   missing_reason="kc not supplied (current growth stage unknown)" if et0_val is not None else "ET0 unavailable")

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

    # --- Irrigation depth to field capacity
    z_r, eff, area = p.get("z_r_m"), p.get("irrigation_efficiency"), p.get("area_feddan")
    if theta is not None and theta_fc is not None and z_r:
        net_mm, _ = calc_prescriptive_irrigation(theta_fc, theta, float(z_r), 1.0)
        gross_mm = net_mm / float(eff) if eff else None
        depth = gross_mm if gross_mm is not None else net_mm
        irr = _rec(round(depth, 1), "mm",
                   "degraded",
                   ["theta_root_0_81_m3m3", "theta_fc_soilgrids_m3m3"],
                   ["Depth refills modelled root zone to SoilGrids field capacity; both are "
                    "model/map estimates, not field measurements — verify moisture before irrigating.",
                    "Forecast rain is reported separately and NOT subtracted (effective-rain "
                    "fraction unknown); leaching requirement for salinity is not included.",
                    "No canal quota, pump capacity or scheduling constraint is modelled."]
                   + (["Net depth only: application efficiency not supplied."] if eff is None else [])
                   + (["Depth >100 mm: likely cross-model disagreement; field-check before use."] if depth > 100 else [])
                   + [urgency_note],
                   assumptions=[{"name": "z_r_m", "value": z_r, "source": p.get("z_r_source", "caller_supplied")}]
                   + ([{"name": "irrigation_efficiency", "value": eff, "source": "caller_supplied"}] if eff else []),
                   net_depth_mm=round(net_mm, 1),
                   gross_depth_mm=round(gross_mm, 1) if gross_mm is not None else None,
                   volume_per_feddan_m3=round(depth * FEDDAN_M3_PER_MM, 1),
                   volume_total_m3=round(depth * FEDDAN_M3_PER_MM * float(area), 1) if area else None,
                   urgency=urgency, urgency_basis_rew=round(rew, 3) if rew is not None else None,
                   precip_forecast_next_24h_mm=precip24)
    else:
        missing = [n for n, v in [("theta_root", theta), ("theta_fc", theta_fc), ("z_r_m", z_r)] if v is None]
        irr = _rec(None, "mm", "unavailable", [],
                   ["No irrigation depth without moisture, field capacity and root depth."],
                   missing_reason=f"missing inputs: {', '.join(missing)}",
                   net_depth_mm=None, gross_depth_mm=None, volume_per_feddan_m3=None,
                   volume_total_m3=None, urgency=urgency,
                   urgency_basis_rew=round(rew, 3) if rew is not None else None,
                   precip_forecast_next_24h_mm=precip24)

    # --- ESI via PT-JPL: only with caller NDVI + daytime radiation
    ndvi = p.get("ndvi")
    esi_val = eta_val = None
    if ndvi is None:
        esi = _rec(None, "ratio ETa/PET (0-1)", "unavailable", [],
                   ["No keyless NDVI source is connected (HLS/Sentinel needs Earthdata "
                    "token + processing). Soil REW above is not a substitute ESI."],
                   missing_reason="ndvi not supplied and no satellite NDVI ingestion connected",
                   eta_mm_day=None)
    elif None in (t_air, rh, theta, theta_fc, theta_wp) or et0_val is None or sw is None:
        esi = _rec(None, "ratio ETa/PET (0-1)", "unavailable", [],
                   ["PT-JPL needs live t_air/rh/theta, SoilGrids fc/wp, ET0 and radiation."],
                   missing_reason="one or more live PT-JPL inputs unavailable (see inputs)",
                   eta_mm_day=None)
    elif sw <= 20.0:
        esi = _rec(None, "ratio ETa/PET (0-1)", "unavailable",
                   ["shortwave_radiation_wm2"],
                   ["Instantaneous PT-JPL ESI at night/low radiation is not meaningful."],
                   missing_reason=f"shortwave radiation {sw} W/m2 <= 20 (night/low sun); retry in daytime",
                   eta_mm_day=None)
    elif ndvi <= 0:
        esi = _rec(None, "ratio ETa/PET (0-1)", "unavailable", [],
                   ["PT-JPL vegetation constraints need NDVI > 0."],
                   missing_reason="ndvi <= 0", eta_mm_day=None)
    else:
        r_net = (1.0 - ALBEDO) * sw
        cons = calc_pt_jpl_constraints(
            t_air=t_air, rh=rh / 100.0, f_apar=float(ndvi),
            f_ipar=min(1.0, float(ndvi) * 1.05), t_opt=float(p.get("t_opt_c") or 26.0),
            theta_root=theta, theta_fc=theta_fc, theta_wp=theta_wp)
        fluxes = calc_pt_jpl_fluxes(r_net=r_net, fc=calc_fc(ndvi=float(ndvi)), constraints=cons)
        _, eta_val = calc_actual_eta(fluxes["le_c"], le_soil=fluxes["le_s"])
        esi_val = calc_esi(eta_val, et0_val)
        esi = _rec(round(esi_val, 3), "ratio ETa/PET (0-1)", "degraded",
                   ["t_air_c", "rh_pct", "theta_root_0_81_m3m3", "theta_fc_soilgrids_m3m3",
                    "theta_wp_soilgrids_m3m3", "shortwave_radiation_wm2"] + et0["inputs_used"],
                   ["PT-JPL-inspired estimate, not ECOSTRESS ESI. R_net approximated as "
                    "(1-albedo)x shortwave (longwave omitted); instantaneous ETa rate divided "
                    "by daily ET0; NDVI is caller-supplied with caller provenance."],
                   assumptions=[{"name": "ndvi", "value": ndvi, "source": "caller_supplied"},
                                {"name": "albedo", "value": ALBEDO, "source": "declared_assumption"},
                                {"name": "f_apar_equals_ndvi", "value": True, "source": "declared_approximation"}],
                   eta_mm_day=round(eta_val, 2))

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
              and h.get("t_air_c") is not None and h["t_air_c"] <= SPRAY_MAX_TEMP_C
              and h.get("precip_mm") is not None and h["precip_mm"] <= SPRAY_MAX_PRECIP_MM_H)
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
                               "value": {"max_wind_ms": SPRAY_MAX_WIND_MS, "max_temp_c": SPRAY_MAX_TEMP_C,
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
            "No NDVI/canopy/SMAP/ECOSTRESS ingestion is connected; ESI needs caller NDVI.",
            "Thresholds (spray, heat, rain, REW drop, delta-ESI) are declared and uncalibrated.",
            "Verify soil moisture and crop stage in the field before acting on irrigation/ESI.",
        ],
    }
