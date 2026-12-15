# -*- coding: utf-8 -*-
"""
BlinkFarms execution audit logger — honest-limits edition.

Contract:
- Computes ONLY from inputs actually supplied or actually fetched
  (NASA POWER daily weather). Anything without an input is recorded as
  "unavailable" with a reason; no fixed ET0/reflectance/fever/TOPSIS/
  economics numbers are ever written into a report.
- No "validated" / "zero mock" stamps. The report states its own limits:
  no SMAP/ECOSTRESS/HLS ingestion, no field calibration.
- field_id / run_id are strictly sanitized before any filesystem use
  (path-traversal safe); run directories are resolved inside the audit
  base directory.
"""

import os
import re
import json
import time
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional, Tuple

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_RUN_ID_RE = re.compile(r"^RUN_[A-Za-z0-9_-]{1,96}$")


def sanitize_id(value: str, kind: str = "field_id") -> str:
    """Reject anything that could escape the audit directory."""
    if not isinstance(value, str) or not _ID_RE.match(value):
        raise ValueError(
            f"invalid {kind}: must match [A-Za-z0-9_-]{{1,64}} (no path separators or dots)"
        )
    return value


def resolve_run_dir(run_id: str, audit_base_dir: Optional[str] = None) -> str:
    """Resolve a run directory strictly inside the audit base directory."""
    if not isinstance(run_id, str) or not _RUN_ID_RE.match(run_id):
        raise ValueError("invalid run_id")
    if audit_base_dir is None:
        audit_base_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audit_runs")
    base = os.path.realpath(audit_base_dir)
    run_dir = os.path.realpath(os.path.join(base, run_id))
    if os.path.commonpath([base, run_dir]) != base:
        raise ValueError("run_id escapes audit directory")
    return run_dir


LIMITATIONS = [
    "لا يوجد ingestion فعلي لـSMAP أو ECOSTRESS أو HLS/Sentinel/Landsat في هذا المسار؛ أي قيمة أقمار غير مُدخلة صراحة تظهر كغير متاحة.",
    "NASA POWER بيانات طقس يومية شبكية متأخرة، ليست حساس حقل ولا رصدًا لحظيًا.",
    "المؤشرات والدرجات غير المعايرة موسومة كذلك؛ لا يوجد تحقق ميداني (ground truth) لهذا التقرير.",
    "هذا التقرير سجل تنفيذ وحدود، لا شهادة اعتماد ولا إثبات دقة زراعية.",
]


class BlinkExecutionAuditor:
    def __init__(
        self,
        field_id: str,
        farm_name: str,
        center_coords: Tuple[float, float],
        boundary_polygon: Optional[List[List[float]]] = None,
        area_feddan: Optional[float] = None,
        soil_type: Optional[str] = None,
        irrigation_system: Optional[str] = None,
        baseline_crop: Optional[str] = None,
        audit_base_dir: Optional[str] = None,
    ):
        self.field_id = sanitize_id(field_id, "field_id")
        self.farm_name = farm_name
        self.center_lat, self.center_lon = center_coords
        # No invented boundary: keep exactly what the caller supplied (or None).
        self.boundary_polygon = boundary_polygon
        self.area_feddan = area_feddan
        self.soil_type = soil_type
        self.irrigation_system = irrigation_system
        self.baseline_crop = baseline_crop

        self.timestamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        self.run_id = f"RUN_{self.timestamp}_{self.field_id}_{uuid.uuid4().hex[:8]}"

        if audit_base_dir is None:
            audit_base_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audit_runs")
        self.audit_base_dir = audit_base_dir
        self.run_dir = resolve_run_dir(self.run_id, audit_base_dir)

        self.start_time = time.time()
        self.telemetry_ledger: List[Dict[str, Any]] = []
        self.equation_ledger: List[Dict[str, Any]] = []
        self.unavailable: List[Dict[str, str]] = []

    # -- ledger helpers ------------------------------------------------------
    def log_telemetry_fetch(self, provider, endpoint, parameters, response_summary, duration_ms):
        self.telemetry_ledger.append({
            "step_index": len(self.telemetry_ledger) + 1,
            "provider": provider,
            "endpoint": endpoint,
            "parameters": parameters,
            "response_summary": response_summary,
            "duration_ms": duration_ms,
            "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        })

    def log_equation(self, eq_id, name_en, name_ar, formula, inputs, output_val,
                     unit, downstream_consumer, interpretation_ar, status="computed"):
        self.equation_ledger.append({
            "eq_id": f"EQ_{eq_id:02d}",
            "name_en": name_en,
            "name_ar": name_ar,
            "formula": formula,
            "inputs": inputs,
            "output_value": output_val,
            "unit": unit,
            "status": status,
            "downstream_consumer": downstream_consumer,
            "interpretation_ar": interpretation_ar,
            "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        })

    def log_unavailable(self, item: str, reason: str):
        self.unavailable.append({"item": item, "reason": reason})

    # -- finalize -------------------------------------------------------------
    def finalize(self) -> Dict[str, str]:
        os.makedirs(self.run_dir, exist_ok=True)
        total_duration = time.time() - self.start_time

        trace_data = {
            "metadata": {
                "run_id": self.run_id,
                "timestamp_utc": datetime.now(timezone.utc).isoformat(),
                "duration_seconds": round(total_duration, 3),
                "field_id": self.field_id,
                "farm_name": self.farm_name,
                "center_coords": {"lat": self.center_lat, "lon": self.center_lon},
                "boundary_polygon": self.boundary_polygon,
                "boundary_source": "caller_supplied" if self.boundary_polygon else "not_supplied",
                "area_feddan": self.area_feddan,
                "soil_type": self.soil_type,
                "soil_type_source": "caller_supplied_label_not_soilgrids",
                "irrigation_system": self.irrigation_system,
                "baseline_crop": self.baseline_crop,
            },
            "telemetry_ingestion": self.telemetry_ledger,
            "equation_ledger": self.equation_ledger,
            "unavailable": self.unavailable,
            "limitations": LIMITATIONS,
            "validated": False,
        }

        trace_file_path = os.path.join(self.run_dir, "execution_trace.json")
        with open(trace_file_path, "w", encoding="utf-8") as f:
            json.dump(trace_data, f, ensure_ascii=False, indent=2)

        report_md = self._generate_markdown_report(total_duration)
        report_file_path = os.path.join(self.run_dir, "audit_report.md")
        with open(report_file_path, "w", encoding="utf-8") as f:
            f.write(report_md)

        latest_summary_path = os.path.join(self.audit_base_dir, "latest_run.json")
        try:
            with open(latest_summary_path, "w", encoding="utf-8") as f:
                json.dump({
                    "latest_run_id": self.run_id,
                    "field_id": self.field_id,
                    "timestamp": self.timestamp,
                    "run_dir": self.run_dir,
                    "report_path": report_file_path,
                    "trace_path": trace_file_path,
                }, f, ensure_ascii=False, indent=2)
        except Exception:
            pass

        return {
            "run_id": self.run_id,
            "run_dir": self.run_dir,
            "trace_json": trace_file_path,
            "report_md": report_file_path,
        }

    def _generate_markdown_report(self, total_duration: float) -> str:
        lines = [
            "# تقرير سجل تنفيذ BlinkFarms (سجل حدود صادق)",
            f"**Run ID:** `{self.run_id}`  ",
            f"**الوقت (UTC):** `{datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')}`  ",
            f"**زمن التنفيذ:** `{total_duration:.3f}` ثانية",
            "",
            "## مدخلات الحقل (كما أُدخلت، بلا اختراع)",
            f"- الاسم: {self.farm_name} (`{self.field_id}`)",
            f"- الإحداثيات: {self.center_lat}, {self.center_lon}",
            f"- المساحة (فدان): {self.area_feddan if self.area_feddan is not None else 'غير مُدخلة'}",
            f"- نوع التربة (وصف مُدخل، ليس SoilGrids): {self.soil_type or 'غير مُدخل'}",
            f"- نظام الري: {self.irrigation_system or 'غير مُدخل'}",
            f"- المحصول الأساسي: {self.baseline_crop or 'غير مُدخل'}",
            f"- المضلع: {'مُدخل من المستدعي' if self.boundary_polygon else 'غير مُدخل (لم يُخترع)'}",
            "",
            "## ما تم جلبه فعليًا",
        ]
        if self.telemetry_ledger:
            for t in self.telemetry_ledger:
                lines.append(f"### {t['provider']} — `{t['endpoint']}`")
                lines.append(f"- زمن الاستجابة: {t['duration_ms']:.1f} ms")
                lines.append("```json")
                lines.append(json.dumps(t["response_summary"], ensure_ascii=False, indent=2))
                lines.append("```")
        else:
            lines.append("- لا شيء. لم يُجلب أي مصدر بيانات في هذا التشغيل.")

        lines += ["", "## المعادلات المحسوبة من مدخلات فعلية"]
        if self.equation_ledger:
            lines.append("| الرمز | المعادلة | المدخلات | الناتج | الحالة |")
            lines.append("|---|---|---|---|---|")
            for eq in self.equation_ledger:
                inputs_str = ", ".join(f"{k}={v}" for k, v in eq["inputs"].items())
                lines.append(
                    f"| {eq['eq_id']} | {eq['name_ar']} | {inputs_str} | "
                    f"{eq['output_value']} {eq['unit']} | {eq['status']} |"
                )
                lines.append(f"| | {eq['interpretation_ar']} | | | |")
        else:
            lines.append("- لا معادلات محسوبة؛ المدخلات غير كافية.")

        lines += ["", "## غير متاح (لم يُخترع)"]
        if self.unavailable:
            for u in self.unavailable:
                lines.append(f"- **{u['item']}**: {u['reason']}")
        else:
            lines.append("- لا شيء مسجل.")

        lines += ["", "## حدود هذا التقرير"]
        for lim in LIMITATIONS:
            lines.append(f"- {lim}")
        lines += [
            "",
            "**الحالة:** سجل تنفيذ غير معاير وغير مُتحقق ميدانيًا. لا ختم اعتماد.",
            "",
        ]
        return "\n".join(lines)


def get_latest_audit_run(audit_base_dir: Optional[str] = None) -> Optional[Dict[str, Any]]:
    if audit_base_dir is None:
        audit_base_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audit_runs")
    latest_file = os.path.join(audit_base_dir, "latest_run.json")
    if os.path.exists(latest_file):
        try:
            with open(latest_file, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return None
    return None


def list_audit_runs(audit_base_dir: Optional[str] = None, limit: int = 20) -> List[Dict[str, Any]]:
    if audit_base_dir is None:
        audit_base_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audit_runs")
    if not os.path.exists(audit_base_dir):
        return []
    runs = []
    for item in sorted(os.listdir(audit_base_dir), reverse=True):
        if not item.startswith("RUN_"):
            continue
        try:
            run_path = resolve_run_dir(item, audit_base_dir)
        except ValueError:
            continue
        trace_path = os.path.join(run_path, "execution_trace.json")
        if os.path.isdir(run_path) and os.path.exists(trace_path):
            try:
                with open(trace_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                meta = data.get("metadata", {})
                runs.append({
                    "run_id": meta.get("run_id", item),
                    "timestamp": meta.get("timestamp_utc"),
                    "field_id": meta.get("field_id"),
                    "farm_name": meta.get("farm_name"),
                    "duration_seconds": meta.get("duration_seconds"),
                    "run_dir": run_path,
                })
            except Exception:
                continue
        if len(runs) >= limit:
            break
    return runs


def run_audited_field_pipeline(
    field_id: str,
    farm_name: str,
    center_lat: float,
    center_lon: float,
    boundary_polygon: Optional[List[List[float]]] = None,
    area_feddan: Optional[float] = None,
    soil_type: Optional[str] = None,
    irrigation_system: Optional[str] = None,
    baseline_crop: Optional[str] = None,
    candidate_crops: Optional[List[str]] = None,
    priorities: Optional[Dict[str, float]] = None,
    # Optional measured/supplied inputs; absent => unavailable, never invented.
    rho_nir: Optional[float] = None,
    rho_red: Optional[float] = None,
    theta_current: Optional[float] = None,
    theta_fc: Optional[float] = None,
    theta_wp: Optional[float] = None,
    z_r_m: Optional[float] = None,
    canopy_temp_c: Optional[float] = None,
    audit_base_dir: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Audited pipeline that computes only from fetched NASA POWER weather and
    caller-supplied measurements. TOPSIS/economics/XAI/erosion/field-score
    are NOT computed here (no verified inputs for them in this path) and are
    recorded as unavailable instead of being filled with constants.
    """
    from models import (
        calc_ndvi, calc_savi, calc_fc, calc_prescriptive_irrigation,
        calc_canopy_fever_anomaly,
    )

    auditor = BlinkExecutionAuditor(
        field_id=field_id,
        farm_name=farm_name,
        center_coords=(center_lat, center_lon),
        boundary_polygon=boundary_polygon,
        area_feddan=area_feddan,
        soil_type=soil_type,
        irrigation_system=irrigation_system,
        baseline_crop=baseline_crop,
        audit_base_dir=audit_base_dir,
    )

    # 1) NASA POWER daily weather (the only external fetch in this path).
    weather = None
    et0 = None
    try:
        from nasa_client import fetch_nasa_power_live, compute_live_biophysical_atmosphere
        t0 = time.time()
        power_data = fetch_nasa_power_live(center_lat, center_lon)
        duration_ms = (time.time() - t0) * 1000.0
        bio_atm = compute_live_biophysical_atmosphere(power_data)
        et0 = bio_atm.get("et0_mm_day")
        weather = {
            "observation_date": power_data.get("observation_date"),
            "status_reported_by_client": power_data.get("status"),
            "t_air_c": power_data.get("t_air"),
            "t_max_c": power_data.get("t_max"),
            "t_min_c": power_data.get("t_min"),
            "relative_humidity": power_data.get("relative_humidity"),
            "wind_speed_2m_m_s": power_data.get("wind_speed_2m"),
            "solar_radiation_mj_m2": power_data.get("solar_insolation_mj_m2"),
            "precipitation_mm": power_data.get("precip_mm"),
            "note": "NASA POWER daily gridded weather (delayed), not a field sensor or real-time feed",
        }
        auditor.log_telemetry_fetch(
            provider="NASA POWER (daily agroclimatology)",
            endpoint="temporal/daily/point",
            parameters={"lat": center_lat, "lon": center_lon},
            response_summary=weather,
            duration_ms=duration_ms,
        )
        if et0 is not None:
            auditor.log_equation(
                eq_id=1,
                name_en="Reference evapotranspiration ET0 (from fetched weather)",
                name_ar="البخرنتح المرجعي ET0 من طقس NASA POWER المجلوب",
                formula="FAO-56 Penman-Monteith via nasa_client.compute_live_biophysical_atmosphere",
                inputs={"observation_date": weather["observation_date"], "t_air_c": weather["t_air_c"]},
                output_val=et0, unit="mm/day",
                downstream_consumer="report",
                interpretation_ar="محسوب من طقس يومي مجلوب فعليًا؛ دقته مرتبطة بشبكة NASA POWER وتأخيرها.",
            )
    except Exception as e:
        auditor.log_unavailable("NASA POWER weather", f"fetch failed: {e}; no fallback values invented")

    # 2) Vegetation indices only from supplied reflectances.
    ndvi = savi = fc = None
    if rho_nir is not None and rho_red is not None:
        ndvi = round(calc_ndvi(rho_nir, rho_red), 4)
        savi = round(calc_savi(rho_nir, rho_red), 4)
        fc = round(calc_fc(ndvi=ndvi, savi=savi), 4)
        auditor.log_equation(
            eq_id=2, name_en="NDVI from supplied reflectances",
            name_ar="NDVI من انعكاسات مُدخلة",
            formula="NDVI = (NIR - Red) / (NIR + Red)",
            inputs={"rho_nir": rho_nir, "rho_red": rho_red},
            output_val=ndvi, unit="index",
            downstream_consumer="report",
            interpretation_ar="محسوب من انعكاسات أُدخلت صراحة؛ مصدرها ومسؤوليتها على المُدخل، لا رصد HLS موصول.",
        )
        auditor.log_equation(
            eq_id=3, name_en="SAVI / fractional cover from supplied reflectances",
            name_ar="SAVI ونسبة التغطية من انعكاسات مُدخلة",
            formula="SAVI = 1.5*(NIR-Red)/(NIR+Red+0.5); fc from NDVI scaling",
            inputs={"rho_nir": rho_nir, "rho_red": rho_red, "savi": savi},
            output_val=fc, unit="fraction",
            downstream_consumer="report",
            interpretation_ar="تقدير من مدخلات مُدخلة، غير معاير ميدانيًا.",
            status="estimated_uncalibrated",
        )
    else:
        auditor.log_unavailable("NDVI/SAVI/fc", "no NIR/Red reflectances supplied and no HLS/Sentinel ingestion connected")

    # 3) Canopy fever only from a supplied canopy temperature + fetched air temp.
    canopy_fever = None
    if canopy_temp_c is not None and weather and weather.get("t_air_c") is not None:
        canopy_fever = calc_canopy_fever_anomaly(canopy_temp_c, weather["t_air_c"])
        auditor.log_equation(
            eq_id=4, name_en="Canopy fever anomaly (supplied canopy temp)",
            name_ar="حمى الكانوبي من حرارة مُدخلة",
            formula="fever = T_canopy - (T_air - 2.5)  [baseline -2.5C is a declared assumption]",
            inputs={"canopy_temp_c": canopy_temp_c, "t_air_c": weather["t_air_c"]},
            output_val=canopy_fever, unit="°C",
            downstream_consumer="report",
            interpretation_ar="خط الأساس -2.5°م افتراض معلن غير معاير لهذا الحقل.",
            status="estimated_uncalibrated",
        )
    else:
        auditor.log_unavailable("canopy temperature / fever", "no canopy temperature supplied and no ECOSTRESS ingestion connected")

    # 4) Irrigation depth only from supplied soil-moisture inputs.
    prescribed_depth_mm = prescribed_vol_m3_feddan = None
    if theta_current is not None and theta_fc is not None and theta_wp is not None and z_r_m is not None:
        # Same physical bounds as every other path (RAW/TAW, conflict gate).
        from agronomy import assess_soil_water
        assess = assess_soil_water(theta_current, theta_fc, theta_wp, z_r_m)
        prescribed_depth_mm = assess["recommended_net_mm"]
        prescribed_vol_m3_feddan = (round(prescribed_depth_mm * 4.20083, 1)
                                    if prescribed_depth_mm is not None else None)
        auditor.log_equation(
            eq_id=5, name_en="Net irrigation depth to field capacity",
            name_ar="عمق الري الصافي للسعة الحقلية",
            formula="depth_mm = min(refill_to_fc, RAW/TAW bound); null on severe source conflict",
            inputs={"theta_fc": theta_fc, "theta_wp": theta_wp,
                    "theta_current": theta_current, "z_r_m": z_r_m,
                    "taw_mm": assess["taw_mm"], "conflict_level": assess["conflict_level"]},
            output_val=prescribed_depth_mm, unit="mm",
            downstream_consumer="report",
            interpretation_ar="صافي قبل كفاءة التطبيق؛ لا يشمل غسيل ملوحة أو تنبؤ مطر.",
        )
    else:
        auditor.log_unavailable("irrigation prescription", "theta_current/theta_fc/theta_wp/z_r not supplied; soil moisture is not measured by this engine")

    # 5) Explicitly not computed in this path.
    for item, reason in [
        ("SMAP soil moisture", "no SMAP ingestion connected"),
        ("ECOSTRESS ESI", "no ECOSTRESS ingestion connected"),
        ("TOPSIS crop ranking", "not computed in audit path; no verified criteria matrix supplied"),
        ("yield / economics", "no verified yield, price, or cost inputs supplied to audit path"),
        ("field intelligence score", "uncalibrated index not computed without full measured inputs"),
        ("erosion", "no verified rainfall-intensity/cover/residue/slope inputs supplied to audit path"),
        ("XAI rationale", "template rationale is not evidence; omitted from audit"),
    ]:
        auditor.log_unavailable(item, reason)

    result_paths = auditor.finalize()
    return {
        "success": True,
        "run_id": auditor.run_id,
        "field_id": auditor.field_id,
        "farm_name": farm_name,
        "file_paths": result_paths,
        "weather": weather,
        "et0_mm_day": et0,
        "ndvi": ndvi,
        "savi": savi,
        "fc": fc,
        "canopy_fever_c": canopy_fever,
        "prescribed_irrigation_mm": prescribed_depth_mm,
        "prescribed_irrigation_m3_feddan": prescribed_vol_m3_feddan,
        "unavailable": auditor.unavailable,
        "limitations": LIMITATIONS,
        "validated": False,
    }
