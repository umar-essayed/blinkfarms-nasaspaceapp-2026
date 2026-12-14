# -*- coding: utf-8 -*-
"""Audit-logger honesty contract.

The old test ran a full "Toshka audit" over the network and asserted only
that 24 equations existed, so it passed even with fixed invented outputs.
An audit trail with invented numbers is worse than none: these tests assert
the logger cannot stamp fixed values as validated fact.
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

ENGINE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _audit_source():
    with open(os.path.join(ENGINE_ROOT, "audit_logger.py"), encoding="utf-8") as fh:
        return fh.read()


def test_audit_logger_has_no_validated_zero_mock_stamp():
    src = _audit_source()
    for claim in ("ZERO MOCK", "100% COMPLETE & VALIDATED", "ZERO MOCK DATA"):
        assert claim not in src, f"Audit logger still stamps {claim!r}"


def test_audit_logger_has_no_fixed_telemetry_values():
    src = _audit_source()
    # Fixed ET0 / reflectance / canopy-fever constants from the audit (item 8).
    for pattern in (r"et0\w*\s*=\s*5\.75", r"nir\w*\s*=\s*0\.42", r"canopy\w*fever\w*\s*=\s*3\.7"):
        assert not re.search(pattern, src, re.IGNORECASE), f"Fixed audit value matches {pattern}"


def test_audit_module_imports_without_network():
    import audit_logger  # noqa: F401
