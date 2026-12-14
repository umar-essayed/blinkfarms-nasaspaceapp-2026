"""Live proof: fetch every source for one real point and print evidence.

Usage: python3 scripts/live_data_proof.py [lat lon]
Default point: Nile Delta farmland (30.95, 31.10). No keys required except
Earthdata, which must report not_configured when the token is absent.
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                "..", "blinkengine"))
from live_data import fetch_live_bundle  # noqa: E402

lat = float(sys.argv[1]) if len(sys.argv) > 1 else 30.95
lon = float(sys.argv[2]) if len(sys.argv) > 2 else 31.10
bundle = fetch_live_bundle(lat, lon)
print(f"point=({lat},{lon}) retrieved_at={bundle['retrieved_at']}")
for name, r in bundle["sources"].items():
    p, d = r["provenance"], r["data"] or {}
    detail = ""
    if name == "open_meteo" and d:
        detail = (f"current={d['current'].get('temperature_2m')}C "
                  f"soil0-1cm={d['soil_moisture_now_m3_m3'].get('soil_moisture_0_to_1cm')} "
                  f"et0_today={d['daily']['et0_fao_evapotranspiration'][0]}mm")
    elif name == "nasa_power" and d:
        detail = f"t_air={d.get('t_air')}C precip={d.get('precip_mm')}mm"
    elif name == "soilgrids" and d:
        clay = d["properties"].get("clay", {}).get("depths", {}).get("0-5cm", {})
        detail = f"clay0-5cm={clay.get('mean')}{clay.get('unit')} null={d['null_cells']}/{d['total_cells']}"
    elif name in ("sentinel2", "landsat") and d:
        s = d.get("selected_scene") or {}
        detail = (f"scene={s.get('id')} cloud={s.get('cloud_cover_pct')}% "
                  f"ndvi={d.get('ndvi')} thumb={s.get('thumbnail_url')}")
    elif name == "modis_ndvi" and d:
        detail = f"latest={d.get('latest')}"
    elif name == "earthdata":
        detail = f"token_present={d.get('token_present')}"
    print(f"{name:12s} status={r['status']:15s} obs={p['observation_time']} "
          f"age_days={p['observation_age_days']} attempts={p['attempts']} "
          f"degraded={p['degraded_reasons']} {detail}")
if "--json" in sys.argv:
    print(json.dumps(bundle, indent=1)[:4000])
