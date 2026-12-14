# ==============================================================================
# BlinkFarms — Supabase (PostgreSQL + pgvector) Python client
#
# Honesty contract (audit item 47): this client never fabricates results.
#   * No connection configured / connection failed / query failed /
#     row absent  ->  get_farm_memory returns None, save_simulation_result
#     returns False, semantic_knowledge_search returns []. There is no
#     constant "local memory", no fake success, and no canned knowledge
#     snippet presented as a search result.
#   * Creating a client object does not prove the server is reachable, so
#     connection_verified stays False until health_check() completes a
#     real query. is_connected (kept for compatibility) only means a
#     client object exists.
#
# Documented API breaks vs. the previous version:
#   * get_farm_memory return type is Optional[Dict] (was: always a dict,
#     with invented values when disconnected).
#   * save_simulation_result returns False when disconnected (was: True).
#   * semantic_knowledge_search returns [] when unavailable (was: one
#     hard-coded snippet). Invalid embeddings raise ValueError.
#   * Status is reported via .status / .last_error and the *_result
#     helpers instead of print() calls.
# ==============================================================================

import logging
import math
import os
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)


class SupabaseManager:
    """Thin wrapper over the Supabase client with explicit failure states.

    Credentials come from SUPABASE_URL / SUPABASE_KEY unless passed in.
    A pre-built client may be injected (used by tests); injected clients
    are still unverified until health_check() succeeds.
    """

    def __init__(
        self,
        supabase_url: Optional[str] = None,
        supabase_key: Optional[str] = None,
        client: Any = None,
    ):
        self.supabase_url = supabase_url if supabase_url is not None else os.getenv("SUPABASE_URL", "")
        self.supabase_key = supabase_key if supabase_key is not None else os.getenv("SUPABASE_KEY", "")
        self.client = client
        self.is_connected = client is not None
        self.connection_verified = False
        self.last_error: Optional[str] = None
        if client is not None:
            self.status = "client_injected_unverified"
        elif self.supabase_url and self.supabase_key:
            self._init_connection()
        else:
            self.status = "not_configured"
            self.last_error = "SUPABASE_URL / SUPABASE_KEY are not set"

    def _init_connection(self) -> None:
        try:
            from supabase import create_client

            self.client = create_client(self.supabase_url, self.supabase_key)
            self.is_connected = True
            # create_client does not contact the server; reachability and
            # credential validity are unproven until health_check().
            self.status = "client_created_unverified"
        except Exception as exc:
            self.client = None
            self.is_connected = False
            self.status = "connection_failed"
            self.last_error = f"Supabase client creation failed: {exc}"
            logger.warning("%s", self.last_error)

    def health_check(self) -> Dict[str, Any]:
        """Run one real read query to prove reachability; never fakes success."""
        if not self.is_connected or self.client is None:
            return {"ok": False, "status": self.status, "error": self.last_error}
        try:
            self.client.table("field_memory_states").select("farm_id").limit(1).execute()
        except Exception as exc:
            self.connection_verified = False
            self.status = "query_failed"
            self.last_error = f"Supabase health check failed: {exc}"
            logger.warning("%s", self.last_error)
            return {"ok": False, "status": self.status, "error": self.last_error}
        self.connection_verified = True
        self.status = "connected_verified"
        self.last_error = None
        return {"ok": True, "status": self.status, "error": None}

    def _unavailable(self, operation: str) -> Dict[str, Any]:
        return {
            "ok": False,
            "status": self.status,
            "data": None,
            "error": self.last_error or f"{operation}: Supabase is not connected",
        }

    def get_farm_memory_result(self, farm_id: str) -> Dict[str, Any]:
        """Return {ok, status, data, error}; data is None unless a row exists."""
        if not isinstance(farm_id, str) or not farm_id.strip():
            raise ValueError("farm_id must be a non-empty string")
        if not self.is_connected or self.client is None:
            return self._unavailable("get_farm_memory")
        try:
            response = (
                self.client.table("field_memory_states")
                .select("*")
                .eq("farm_id", farm_id)
                .execute()
            )
        except Exception as exc:
            self.last_error = f"Error reading field memory from Supabase: {exc}"
            logger.warning("%s", self.last_error)
            return {"ok": False, "status": "query_failed", "data": None, "error": self.last_error}
        rows = getattr(response, "data", None) or []
        if not rows:
            return {"ok": True, "status": "not_found", "data": None, "error": None}
        return {"ok": True, "status": "found", "data": rows[0], "error": None}

    def get_farm_memory(self, farm_id: str) -> Optional[Dict[str, Any]]:
        """Return the stored memory row, or None if absent/unavailable.

        Never returns invented default memory.
        """
        return self.get_farm_memory_result(farm_id)["data"]

    def save_simulation_result(self, farm_id: str, strategy_data: Dict[str, Any]) -> bool:
        """Insert a rotation plan; True only when Supabase accepted the row."""
        if not isinstance(farm_id, str) or not farm_id.strip():
            raise ValueError("farm_id must be a non-empty string")
        if not isinstance(strategy_data, dict) or not strategy_data:
            raise ValueError("strategy_data must be a non-empty dict")
        existing_farm_id = strategy_data.get("farm_id")
        if existing_farm_id is not None and existing_farm_id != farm_id:
            raise ValueError(
                f"strategy_data farm_id {existing_farm_id!r} does not match {farm_id!r}"
            )
        if not self.is_connected or self.client is None:
            self.last_error = self.last_error or "save_simulation_result: Supabase is not connected"
            logger.warning("Refusing to report a save that did not happen: %s", self.last_error)
            return False
        row = dict(strategy_data)
        row.setdefault("farm_id", farm_id)
        try:
            self.client.table("rotation_simulation_plans").insert(row).execute()
        except Exception as exc:
            self.last_error = f"Error writing simulation result to Supabase: {exc}"
            logger.warning("%s", self.last_error)
            return False
        return True

    def semantic_knowledge_search(
        self, query_embedding: List[float], match_count: int = 3
    ) -> List[Dict[str, Any]]:
        """pgvector cosine search via RPC; [] when unavailable or no matches.

        No canned fallback snippet is returned as if it were a result.
        """
        if (
            not isinstance(query_embedding, (list, tuple))
            or len(query_embedding) == 0
            or any(
                isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(float(v))
                for v in query_embedding
            )
        ):
            raise ValueError("query_embedding must be a non-empty list of finite numbers")
        if isinstance(match_count, bool) or int(match_count) != match_count or not (1 <= match_count <= 100):
            raise ValueError(f"match_count must be an integer in [1, 100], got {match_count!r}")
        if not self.is_connected or self.client is None:
            self.last_error = self.last_error or "semantic_knowledge_search: Supabase is not connected"
            logger.warning("Knowledge search unavailable: %s", self.last_error)
            return []
        try:
            response = self.client.rpc(
                "match_agronomic_knowledge",
                {
                    "query_embedding": [float(v) for v in query_embedding],
                    "match_threshold": 0.60,
                    "match_count": int(match_count),
                },
            ).execute()
        except Exception as exc:
            self.last_error = f"Error querying pgvector: {exc}"
            logger.warning("%s", self.last_error)
            return []
        return getattr(response, "data", None) or []


# Global singleton. Construction reads env vars only; with no credentials it
# stays honestly "not_configured" and every operation reports unavailability.
supabase_db = SupabaseManager()
