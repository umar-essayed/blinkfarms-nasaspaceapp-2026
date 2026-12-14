# NASA data sources — used, configurable, reference, unproven

This document separates what BlinkFarms actually uses from references and
plans. Selling a reference as an operational input was a defect; this split
is the correction.

## Used in the product today

| Source | Status | Limits |
|---|---|---|
| NASA POWER (daily) | Fetched by engine and UI | Delayed several days, coarse grid, modeled/reanalysis weather — not real-time, not a field sensor. Fill/substituted values are flagged degraded with observation date and age. |

## Configurable structure, not ingesting values

| Source | Status | Limits |
|---|---|---|
| Earthdata CMR metadata search | Token check / granule metadata only | Does not download data or extract values. Without `EARTHDATA_BEARER_TOKEN`: `not_configured`, zero network calls. |
| SMAP / ECOSTRESS / HLS collections | Registered in `blinkengine/satellite_ingestion.py` | `value: None` always until download, QA masking, and extraction are built and verified with a real account. No soil-moisture, canopy-temperature, or NDVI values come from these today. |

## Reference / planned only (not used)

MODIS, Sentinel-1/2, Landsat, GPM/IMERG, GRACE-FO, SoilGrids, SRTM/NASADEM,
and ARC/Ministry publications are references or future plans. No code path
ingests them, and no output may cite them as its source.

## Unproven claims removed

- Early-warning lead time (any number of days): unproven; prior figure was a
  synthetic-slope artifact.
- R² / ground-truth validation: unproven; prior figure used 14 hand-written
  illustrative rows.
- 30 m satellite diagnosis, official cultivar certification, official
  prices, guaranteed water savings or profit: unproven / not implemented.

Map imagery in the UI is Esri World Imagery (attribution shown, capture date
unknown), not NASA/Sentinel/Landsat imagery.
