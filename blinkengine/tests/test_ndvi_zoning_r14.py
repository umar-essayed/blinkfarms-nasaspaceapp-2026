"""R14: in-field greenness zones from the polygon NDVI samples.

Absolute 0.2/0.4 cuts (same scale as the UI legend), sample-based and
labelled as such — the map layer uses full-raster counts, so engine
shares carry basis="sample" and their granularity. No cause is named.
"""
import os
import sys

ENGINE_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

import live_data  # noqa: E402


def test_thresholds_are_the_declared_absolute_cuts():
    assert live_data.ZONE_LOW_MAX == 0.2
    assert live_data.ZONE_MID_MAX == 0.4
    zones = live_data.sample_zones([0.19, 0.2, 0.39, 0.4, 0.9])
    assert zones["counts"] == {"low": 1, "mid": 2, "high": 2}
    assert zones["basis"] == "sample"
    assert zones["thresholds"] == {"low_max": 0.2, "mid_max": 0.4}
    assert zones["samples_valid"] == 5


def test_no_samples_no_zones():
    assert live_data.sample_zones([]) is None


def test_recommendation_rules():
    # Weak share inside a greener field -> inspect the weak zone.
    weak = live_data.sample_zones([0.1] * 4 + [0.3] * 6 + [0.7] * 10)
    assert weak["share_pct"]["low"] == 20.0
    assert weak["recommendation"] == "inspect_weak"
    # Mostly-low field -> whole-field story, not a zone story.
    whole = live_data.sample_zones([0.1] * 12 + [0.3] * 5 + [0.7] * 3)
    assert whole["recommendation"] == "inspect_whole"
    # Uniformly dense field: terciles would invent a weak third; we don't.
    dense = live_data.sample_zones([0.65] * 20)
    assert dense["share_pct"] == {"low": 0.0, "mid": 0.0, "high": 100.0}
    assert dense["recommendation"] == "none"
    # Just under the declared 15% weak bound: nothing invented.
    borderline = live_data.sample_zones([0.1] * 2 + [0.7] * 12)
    assert borderline["share_pct"]["low"] == 14.3
    assert borderline["recommendation"] == "none"


def test_polygon_stats_carry_sample_zones():
    # _polygon_ndvi_stats with a fake opener: STAC-shaped assets whose
    # TiTiler point reads return fixed DNs (red 500, nir 4000 -> NDVI
    # 0.777..., scl 4 = vegetation). Zones must ride along, labelled.
    import json

    class FakeResponse:
        def __init__(self, payload):
            self._body = json.dumps(payload).encode()
            self.status = 200

        def read(self):
            return self._body

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    def opener(request, timeout=None):
        url = request.full_url if hasattr(request, "full_url") else str(request)
        if "red" in url:
            return FakeResponse({"values": [500]})
        if "scl" in url:
            return FakeResponse({"values": [4]})
        return FakeResponse({"values": [4000]})

    asset = lambda name: {  # noqa: E731
        "href": f"https://example.test/{name}.tif",
        "raster:bands": [{"scale": 0.0001, "offset": -0.1, "nodata": 0}],
    }
    assets = {"red": asset("red"), "nir": asset("nir"), "scl": asset("scl")}
    square = [(30.80, 31.00), (30.80, 31.01), (30.81, 31.01), (30.81, 31.00)]
    stats, _attempts = live_data._polygon_ndvi_stats(
        "sentinel2", square, assets, True, 10.0, opener)
    assert stats["samples_valid"] >= 3
    zones = stats["sample_zones"]
    assert zones is not None
    assert zones["basis"] == "sample"
    assert zones["share_pct"]["high"] == 100.0
    assert zones["recommendation"] == "none"
