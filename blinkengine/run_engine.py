#!/usr/bin/env python3
# ==============================================================================
# BlinkEngine — Master Runner & CLI Entrypoint
# Launches the FastAPI Telemetry & Decision Support Microservice (Port 8000)
#
# Safe defaults:
#   - ENV=production (no auto-reload) unless ENV=development is set explicitly.
#   - HOST=127.0.0.1 (localhost only) unless HOST is set explicitly.
#   - ALLOW_ANONYMOUS defaults to false: protected endpoints require the
#     x-api-key header to match ENGINE_API_KEY. (api_server.py reads
#     ALLOW_ANONYMOUS at import time; this runner sets the safe default
#     before uvicorn imports the app. Launching uvicorn directly bypasses
#     this runner, so set ALLOW_ANONYMOUS=false in the environment there.)
#   - Refuses to start on a non-localhost bind while anonymous access is
#     enabled or no ENGINE_API_KEY is configured.
# ==============================================================================

import os
import sys

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
if CURRENT_DIR not in sys.path:
    sys.path.insert(0, CURRENT_DIR)

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


def _is_truthy(value):
    return str(value).strip().lower() in ("true", "1", "yes")


def main():
    # Import here so --help-style failures and config validation happen
    # before uvicorn (and therefore api_server) is loaded.
    import uvicorn

    env = os.environ.get("ENV", "production").lower()
    is_development = env in ("development", "dev")
    host = os.environ.get("HOST", "127.0.0.1")

    try:
        port = int(os.environ.get("PORT", "8000"))
    except ValueError:
        print("ERROR: PORT must be an integer.", file=sys.stderr)
        sys.exit(2)
    if not (1 <= port <= 65535):
        print(f"ERROR: PORT {port} is out of range (1-65535).", file=sys.stderr)
        sys.exit(2)

    # Anonymous access is off unless explicitly enabled.
    os.environ.setdefault("ALLOW_ANONYMOUS", "false")
    allow_anonymous = _is_truthy(os.environ["ALLOW_ANONYMOUS"])
    engine_api_key = os.environ.get("ENGINE_API_KEY", "").strip()

    if host not in LOCAL_HOSTS and (allow_anonymous or not engine_api_key):
        print(
            "ERROR: refusing to bind to a non-localhost address "
            f"({host}) while anonymous access is "
            f"{'enabled' if allow_anonymous else 'disabled'} and "
            f"ENGINE_API_KEY is {'set' if engine_api_key else 'not set'}. "
            "Set ALLOW_ANONYMOUS=false and a strong ENGINE_API_KEY, or bind "
            "to 127.0.0.1 behind a reverse proxy.",
            file=sys.stderr,
        )
        sys.exit(2)

    if allow_anonymous:
        print(
            "WARNING: ALLOW_ANONYMOUS is enabled — protected endpoints accept "
            "unauthenticated requests. Local development only.",
            file=sys.stderr,
        )
    elif not engine_api_key:
        print(
            "WARNING: ENGINE_API_KEY is not set while anonymous access is "
            "disabled; protected endpoints will reject requests until a key "
            "is configured.",
            file=sys.stderr,
        )

    reload_enabled = is_development
    print("=" * 75)
    print("  BlinkEngine — Telemetry & Decision Support Microservice")
    print("=" * 75)
    print(
        f"  Environment: {env.upper()} | Host: {host} | Port: {port} | "
        f"Reload: {reload_enabled} | Anonymous: {allow_anonymous}"
    )
    print(f"  Health:      http://127.0.0.1:{port}/api/v1/health")
    print("=" * 75)
    uvicorn.run("api_server:app", host=host, port=port, reload=reload_enabled)


if __name__ == "__main__":
    main()
