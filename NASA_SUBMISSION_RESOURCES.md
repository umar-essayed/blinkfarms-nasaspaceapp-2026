# NASA Space Apps 2026 — resources and honest usage statement

Project: BlinkFarms (Field Shift / Adapting Farms with NASA Data).
Repository: https://github.com/umar-essayed/blinkfarms-nasaspaceapp-2026

## Actually used

- NASA POWER daily weather API — delayed, coarse-grid, with provenance,
  observation date/age, and degraded flags in every response.

## Configurable, not yet ingesting

- Earthdata/CMR metadata search and SMAP/ECOSTRESS/HLS collection registry
  (`blinkengine/satellite_ingestion.py`). Requires an Earthdata account/token
  from the owner; download/QA/extraction are not built, so no values from
  these missions appear in the product.

## References consulted / planned

MODIS, Sentinel-1/2, Landsat/HLS, GPM, GRACE-FO, SoilGrids, SRTM, FAO-56
methodology, and Egyptian crop references informed the design. They are not
operational inputs, and catalog prices/varieties are unverified estimates,
not official ARC/Ministry data.

## Not claimed

No live satellite telemetry, no proven drought lead time, no ground-truth
validation, no official certification or prices, no guaranteed savings or
profit. See `docs/PROOF_LIMITS.md`.
