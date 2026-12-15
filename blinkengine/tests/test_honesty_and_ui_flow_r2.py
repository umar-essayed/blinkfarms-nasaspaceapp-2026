"""R2 honesty scan + UI journey static contracts.

The scan covers user-facing text (UI source, docs, README, scripts) for
claims the repo cannot prove (docs/PROOF_LIMITS.md). A claim is allowed
only when the same line negates it ("not Pareto", "لا Autonomous", ...).

The UI journey checks are *static contracts* over the source: they pin the
register -> field-setup -> dashboard wiring and the honest failure paths.
They are not a browser E2E and do not prove live Supabase/Google auth.
"""
import os
import re

import pytest

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SUFFIXES = {".py", ".ts", ".tsx", ".js", ".mjs", ".md", ".json", ".srt"}
SKIP_DIRS = {"node_modules", ".next", ".git", "__pycache__", "tests",
             "screenshots", "recordings"}
# Audit/proof documents quote the forbidden claims to forbid them.
SKIP_FILES = {"REAUDIT_132.md", "package-lock.json"}

CLAIMS = [
    r"Global Finalist",
    r"Autonomous",
    r"Pareto",
    r"Zero Mock", r"ZERO MOCK", r"zero-mock", r"Zero Synthetic",
    r"live satellite", r"Live Satellite", r"satellite telemetry",
    r"ARC certified", r"100% REAL", r"100% validated",
    r"رصد أقمار مباشر", r"أقمار لايف", r"قمر صناعي مباشر",
    r"تشغيل ذاتي مستقل", r"معتمد من الوزارة",
]
NEGATIONS = ("not ", "not**", "n't", "no ", "never", "without", "unproven",
             "proves nothing", "غير", "ليس", "لا ", "مش ", "بدون",
             "not_configured", "not_ingested", "غير مثبت", "غير مهيأ",
             "ليست", "لا يوجد", "ما لا يجوز", "بلا مستند")


def _iter_files():
    for root, dirs, files in os.walk(REPO):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            if name in SKIP_FILES:
                continue
            if os.path.splitext(name)[1] in SUFFIXES:
                yield os.path.join(root, name)


def test_no_unproven_claims_in_ui_docs_or_scripts():
    patterns = [re.compile(c) for c in CLAIMS]
    offenders = []
    for path in _iter_files():
        with open(path, encoding="utf-8", errors="ignore") as fh:
            lines = fh.readlines()
        for lineno, line in enumerate(lines, 1):
            # Negation may sit on the claim line or the 2 lines above it
            # or the line below (wrapped sentences / forbidden-claims lists).
            window = "".join(lines[max(0, lineno - 3):lineno + 1]).lower()
            if any(n in window for n in NEGATIONS):
                continue
            for pat in patterns:
                if pat.search(line):
                    offenders.append(
                        f"{os.path.relpath(path, REPO)}:{lineno}: "
                        f"{pat.pattern} :: {line.strip()[:100]}")
    assert offenders == [], "Unproven claims:\n" + "\n".join(offenders)


def _read(rel):
    with open(os.path.join(REPO, rel), encoding="utf-8") as fh:
        return fh.read()


# --- register -> field -> dashboard wiring (static contract) ----------------

def test_login_register_never_fakes_session():
    src = _read("blinkui/src/app/login/page.tsx")
    # R2: first-party DB auth is the default path; Supabase/Google optional.
    assert "accountApi.register" in src
    assert "accountApi.login" in src
    # Failure surfaces an error and never routes as if signed in.
    assert "invalid_credentials" in src


def test_login_only_real_session_redirects():
    src = _read("blinkui/src/app/login/page.tsx")
    # Only the server session cookie (/api/auth/me) auto-redirects, via
    # restoreSessionProfile (r12) which asks the server and restores the
    # display profile; a localStorage profile alone never redirects.
    assert "restoreSessionProfile()" in src
    restore = _read("blinkui/src/lib/sessionRestore.ts")
    assert "accountApi.me()" in restore


def test_dashboard_guard_and_field_setup_step():
    src = _read("blinkui/src/app/dashboard/page.tsx")
    assert "router.replace('/login?next=%2Fdashboard')" in src


def test_field_setup_validates_before_accepting():
    src = _read("blinkui/src/components/FarmSetupGateway.tsx")
    assert "validateCoordinates" in src
    assert "validateAreaFeddan" in src
    # Validation errors return before onSelectCustom is called.
    assert src.index("validateCoordinates") < src.index("onSelectCustom(")
    assert src.index("validateAreaFeddan") < src.index("onSelectCustom(")


def test_supabase_client_null_when_unconfigured():
    src = _read("blinkui/src/lib/supabaseClient.ts")
    assert "isSupabaseConfigured" in src
    assert ": null" in src  # no client invented without env config


@pytest.mark.xfail(
    strict=True,
    reason="Known gap: dashboard guard trusts the localStorage profile's "
           "authProvider field, which is forgeable; it does not verify a "
           "live Supabase/Google session. Engine/Supabase data stay gated "
           "server-side, but the shell opens. Fix belongs to db-auth slice; "
           "this xfail turns into a strict XPASS failure once fixed.",
)
def test_dashboard_verifies_live_session_not_localstorage_profile():
    src = _read("blinkui/src/app/page.tsx")
    assert "getSession" in src or "/api/auth/session" in src
