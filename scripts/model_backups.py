#!/usr/bin/env python3
"""Test the main model and every backup in the Hermes profile, in their real configured order.

Runs under Hermes' own Python (its venv), so each entry is resolved and probed exactly the way the
fallback switch would: Hermes' `fallback check` engine, with the primary model added in front.

  python model_backups.py probe [--live] [--only 0,3]   JSON result on stdout (index 0 is the main model)

Statuses: working, auth_invalid (401: expired / invalid key or sign-in), no_credits, rate_limited
(+ reset_at), timeout, not_configured, no_access, model_unavailable, misconfigured, error, unchecked.

Never prints a credential: Hermes redacts known values from error text, and everything that leaves
this script is scrubbed once more (scrub()). Standard library + the Hermes package only.
"""
from __future__ import annotations

import argparse
import contextlib
import io
import json
import logging
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from typing import Any

# Anything shaped like a credential: provider prefixes, bearer tokens, long opaque runs.
_SECRET_SHAPES = re.compile(
    r"(sk-[A-Za-z0-9_\-]{8,}|ak_[A-Za-z0-9_\-]{8,}|AIza[0-9A-Za-z_\-]{10,}|AQ\.[0-9A-Za-z_\-]{10,}|"
    r"xai-[A-Za-z0-9]{8,}|gsk_[A-Za-z0-9]{8,}|Bearer\s+\S+|[A-Za-z0-9_\-]{32,})")


def scrub(text: Any, limit: int = 220) -> str:
    s = _SECRET_SHAPES.sub("***", str(text or ""))
    s = re.sub(r"\s+", " ", s).strip()
    return s[:limit]


# Hermes error_class (from `fallback check`) -> our status. Unlisted live_* classes are "error".
CLASS_STATUS = {
    "auth": "not_configured",
    "config": "misconfigured",
    "live_auth": "auth_invalid",
    "live_auth_permanent": "auth_invalid",
    "live_billing": "no_credits",
    "live_rate_limit": "rate_limited",
    "live_upstream_rate_limit": "rate_limited",
    "live_overloaded": "rate_limited",
    "live_timeout": "timeout",
    "live_model_not_found": "model_unavailable",
    "model_mismatch": "model_unavailable",
    "live_model_entitlement": "no_access",
    "live_region_blocked": "no_access",
    "live_provider_policy_blocked": "no_access",
    "live_server_error": "error",
    "live_response": "error",
}


def status_of(r: dict[str, Any]) -> str:
    """One status word for a `fallback check` result dict (pure; unit-tested)."""
    if r.get("ready"):
        return "working" if r.get("inference_ready") else "unchecked"
    cls = str(r.get("error_class") or "")
    if cls == "auth" and r.get("configured") and "No usable credentials" not in str(r.get("error") or ""):
        return "auth_invalid"  # resolved but refused (e.g. a dead sign-in), not merely missing
    if cls in CLASS_STATUS:
        return CLASS_STATUS[cls]
    err = str(r.get("error") or "").lower()
    if "401" in err or "unauthorized" in err or "invalid api key" in err:
        return "auth_invalid"
    if "402" in err or "credits" in err:
        return "no_credits"
    if "429" in err or "rate limit" in err:
        return "rate_limited"
    if "timed out" in err or "timeout" in err:
        return "timeout"
    return "error"


def primary_entry(cfg: dict[str, Any]) -> dict[str, Any] | None:
    m = cfg.get("model")
    if isinstance(m, str):
        return None  # a bare model name with no provider: nothing to resolve
    if not isinstance(m, dict) or not m.get("provider"):
        return None
    e: dict[str, Any] = {"provider": m.get("provider"), "model": m.get("default") or m.get("model") or ""}
    for k in ("base_url", "api_mode", "key_env", "api_key_env"):
        if m.get(k):
            e[k] = m[k]
    return e


# --------------------------------------------------------------------------------------------------
# Hermes I/O
# --------------------------------------------------------------------------------------------------

def _hermes_imports():
    agent_dir = os.environ.get("HERMES_AGENT_DIR")
    if agent_dir and agent_dir not in sys.path:
        sys.path.insert(0, agent_dir)
    logging.disable(logging.WARNING)
    # Hermes' own launcher step first: it activates the dependency set this install uses (and may
    # re-run this script under the right interpreter, which then prints the result itself).
    import hermes_bootstrap  # noqa: F401
    from hermes_cli.env_loader import load_hermes_dotenv
    load_hermes_dotenv()
    from hermes_cli.config import load_config_readonly
    from hermes_cli.fallback_config import get_fallback_chain
    return load_config_readonly, get_fallback_chain


def _verdict_recorder():
    """Wrap Hermes' error classifier so a rate limit's reset time and the HTTP code survive the probe."""
    import agent.error_classifier as ec
    seen: dict[tuple[str, str], dict[str, Any]] = {}
    lock = threading.Lock()
    original = ec.classify_api_error

    def wrapped(error, *args, **kwargs):
        v = original(error, *args, **kwargs)
        with contextlib.suppress(Exception):
            key = (str(kwargs.get("provider") or "").lower(), str(kwargs.get("model") or ""))
            ctx = getattr(v, "error_context", None) or {}
            with lock:
                seen[key] = {"status_code": getattr(v, "status_code", None), "reset_at": ctx.get("reset_at")}
        return v

    ec.classify_api_error = wrapped
    return seen


def _openrouter_balance() -> dict[str, Any] | None:
    """Credits left on the OpenRouter key Hermes would use: /api/v1/key spends no tokens."""
    try:
        from hermes_cli.auth_openrouter import resolve_openrouter_api_key
        key = resolve_openrouter_api_key()
    except Exception:
        return None
    if not key:
        return None
    req = urllib.request.Request("https://openrouter.ai/api/v1/key", headers={"Authorization": f"Bearer {key}"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            d = (json.loads(r.read().decode("utf-8")) or {}).get("data") or {}
    except urllib.error.HTTPError as e:
        return {"http": e.code}
    except Exception:
        return None
    out: dict[str, Any] = {"usage": d.get("usage"), "limit": d.get("limit"), "remaining": d.get("limit_remaining"),
                           "free_tier": d.get("is_free_tier")}
    try:  # account balance, when the key may read it
        req = urllib.request.Request("https://openrouter.ai/api/v1/credits", headers={"Authorization": f"Bearer {key}"})
        with urllib.request.urlopen(req, timeout=15) as r:
            c = (json.loads(r.read().decode("utf-8")) or {}).get("data") or {}
        if isinstance(c.get("total_credits"), (int, float)) and isinstance(c.get("total_usage"), (int, float)):
            out["balance"] = round(float(c["total_credits"]) - float(c["total_usage"]), 4)
    except Exception:
        pass
    return out


def probe(live: bool, only: set[int] | None) -> dict[str, Any]:
    load_config_readonly, get_fallback_chain = _hermes_imports()
    cfg = load_config_readonly()
    entries: list[tuple[str, dict[str, Any]]] = []
    p = primary_entry(cfg)
    if p:
        entries.append(("primary", p))
    entries += [("fallback", e) for e in get_fallback_chain(cfg) if isinstance(e, dict)]
    picked = [(i, role, e) for i, (role, e) in enumerate(entries) if only is None or i in only]

    seen = _verdict_recorder()
    from hermes_cli.fallback_check import run_checks
    results = run_checks([e for _, _, e in picked], live=live)

    balance = None
    if live and any(str(e.get("provider") or "").lower() == "openrouter" for _, _, e in picked):
        balance = _openrouter_balance()

    now = int(time.time())
    rows = []
    for (i, role, e), r in zip(picked, results):
        d = {**r.__dict__, "ready": r.ready}
        st = status_of(d)
        v = seen.get((r.provider, r.model), {})
        row: dict[str, Any] = {
            "index": i, "role": role, "provider": r.provider, "model": r.model,
            "key_env": e.get("key_env") or None, "base_url": scrub(e.get("base_url") or "", 120) or None,
            "status": st, "error_class": r.error_class or None,
            "detail": scrub(r.error) or None, "latency_ms": r.latency_ms, "checked_at": now, "live": bool(live),
            "auth_source": scrub(r.auth_source, 40) or None, "http": v.get("status_code"),
        }
        if st == "rate_limited" and v.get("reset_at"):
            row["reset_at"] = int(float(v["reset_at"]))
        if r.provider == "openrouter" and balance:
            row["credits"] = balance
        rows.append(row)
    return {"checked_at": now, "live": bool(live), "count": len(entries), "entries": rows}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("action", choices=["probe"])
    ap.add_argument("--live", action="store_true", help="send one minimal request per entry")
    ap.add_argument("--only", default="", help="comma-separated entry indexes (0 = main model)")
    a = ap.parse_args(argv)
    only = {int(x) for x in a.only.split(",") if x.strip().isdigit()} or None
    # Hermes prints notices (and probe threads may too): only the result line goes to the real stdout.
    real, sys.stdout = sys.stdout, io.StringIO()
    try:
        out, code = probe(a.live, only), 0
    except Exception as e:  # report, never a traceback (it could carry request details)
        out, code = {"error": scrub(f"{type(e).__name__}: {e}", 400)}, 1
    finally:
        sys.stdout = real
    print("RESULT " + json.dumps(out))
    return code


if __name__ == "__main__":
    sys.exit(main())
