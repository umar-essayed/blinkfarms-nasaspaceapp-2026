#!/usr/bin/env bash
# BlinkFarms one-command verification.
#
#   bash scripts/verify_all.sh              # python tests + UI typecheck/build
#   bash scripts/verify_all.sh --python-only
#   bash scripts/verify_all.sh --ui-only
#
# Python part: full engine test suite (data-source contracts with mocked
# network, auth/validation/fallback, honesty-claims scan, UI static flow
# contracts). No network, no secrets needed.
# UI part: typecheck + production build without fake env (features without
# keys must degrade honestly, not crash). Skipped with a loud message when
# blinkui/node_modules is absent (run `npm ci` in blinkui first); a skip is
# reported in the summary and does NOT count as a pass.
#
# What this does NOT prove: live NASA/Earthdata/Supabase/Google behaviour,
# browser E2E, or field accuracy. See docs/PROOF_LIMITS.md.
set -u
cd "$(dirname "$0")/.."

MODE="${1:-all}"
PY="${PYTHON:-python3}"
fail=0
skipped=""

run_python() {
  echo "== Python: engine tests (mocked network, no secrets) =="
  if ! "$PY" -c "import fastapi, pytest, httpx" 2>/dev/null; then
    echo "FAIL: python deps missing. Install: $PY -m pip install -r blinkengine/requirements.txt"
    fail=1; return
  fi
  "$PY" -m pytest blinkengine/tests -q -p no:cacheprovider || fail=1
}

run_ui() {
  echo "== UI: typecheck + build (no fake env) =="
  if [ ! -d blinkui/node_modules ]; then
    echo "SKIP: blinkui/node_modules absent (run: cd blinkui && npm ci)"
    skipped="$skipped ui"
    return
  fi
  (cd blinkui && npx tsc --noEmit) || fail=1
  (cd blinkui && npm run build) || fail=1
}

case "$MODE" in
  --python-only) run_python ;;
  --ui-only) run_ui ;;
  all) run_python; run_ui ;;
  *) echo "usage: $0 [--python-only|--ui-only]"; exit 2 ;;
esac

echo "== Summary =="
if [ "$fail" -ne 0 ]; then
  echo "RESULT: FAIL"
  exit 1
fi
if [ -n "$skipped" ]; then
  echo "RESULT: PASS (with SKIPPED:$skipped — not proven)"
else
  echo "RESULT: PASS"
fi
