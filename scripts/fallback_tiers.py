#!/usr/bin/env python3
"""Tiered model fallback for the Hermes profile: keep the star model first, roll over on 429/529.

Hermes already retries a failing call with jittered backoff, benches a rate-limited primary until
its declared reset, and walks `fallback_providers` in order. This script decides WHAT that chain
holds and how patient the retries are, so an Anthropic 429 (usage window) or 529 (overloaded)
lands on a capable backup instead of a dead entry:

  tier 1  backup   high capability, generous TPM   (Claude Sonnet through OpenRouter's pooled routes)
  tier 2  burst    high speed for bursts            (Gemini Flash, native Google first, then OpenRouter)
  tier 3  reserve  every other entry already in the chain, original order (nothing is deleted)

Plus the safeguards around it (see POLICY): fewer retries against a failing provider before the
hand-off, no switch when the primary says it reopens within 90 s (keeps the star model and its
prompt cache), and compaction rules that keep the payload lean, since input tokens are what trip
the per-minute limit in the first place.

  python fallback_tiers.py plan                 what apply would write (JSON), changes nothing
  python fallback_tiers.py apply [--dry-run]    back up config.yaml, then write chain + policy via `hermes config set`
  python fallback_tiers.py status [--live]      `hermes fallback check`, tier-labelled, cached for the Console
  python fallback_tiers.py api                  JSON on stdin {"action": "plan"|"status"|"apply", ...} for app routes

Profile: --home, else HERMES_HOME, else <LOCALAPPDATA>/hermes/profiles/<HERMES_PROFILE | config.json
hermes_profile>. Standard library only. Never reads or prints credential values.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

AOS = Path(os.environ.get("AGENTIC_OS_HOME") or (Path.home() / ".hermes" / "agentic-os"))
STATUS_FILE = AOS / "fallback-status.json"

TIERS: list[dict[str, Any]] = [
    {
        "tier": "backup",
        "label": "First-line backup: high capability, generous TPM",
        "entries": [{"provider": "openrouter", "model": "anthropic/claude-sonnet-5.5"}],
    },
    {
        "tier": "burst",
        "label": "High-speed burst",
        "entries": [
            # Native Google first: its own billing domain, so it still answers when OpenRouter is the problem.
            {"provider": "gemini", "model": "gemini-3.8-flash"},
            {"provider": "openrouter", "model": "google/gemini-3.8-flash"},
        ],
    },
]
RESERVE = {"tier": "reserve", "label": "Reserve: the rest of the existing chain"}

# Written with `hermes config set`; every key is documented Hermes config.
POLICY: dict[str, Any] = {
    # Backoff: 2 retries (jittered, ~2.5 s then ~5 s) before handing off, instead of 3 against a provider
    # that is already refusing. Usage-window 429s with a declared reset skip straight to the bench.
    "agent.api_max_retries": 2,
    # A primary that says it reopens within 90 s is waited out, not swapped: keeps the star model and
    # avoids two prompt-cache re-reads at full price.
    "fallback.min_switch_reset_seconds": 90,
    # Lean payload. Compact at 30% of the window (was 50%: on a 1M-token model that re-sent ~500k tokens a call).
    "compression.threshold": 0.3,
    # No-LLM prune of old bulky tool output once re-sent history passes 80k tokens (was off).
    "compression.proactive_prune_tokens": 80000,
    # A thread picked up after 30 min idle compacts first instead of re-reading stale history.
    "compression.idle_compact_after_seconds": 1800,
    # The summariser defaults to the main model, which is the one being rate limited: give it a fast way out.
    "auxiliary.compression.fallback_chain": [
        {"provider": "gemini", "model": "gemini-3.8-flash"},
        {"provider": "openrouter", "model": "google/gemini-3.8-flash"},
    ],
}

SECRET_FIELDS = re.compile(r"^(api_key|key|token|secret|password)$", re.I)


# --------------------------------------------------------------------------------------------------
# Pure planning (unit-tested)
# --------------------------------------------------------------------------------------------------

def entry_key(e: dict[str, Any]) -> tuple[str, str, str]:
    return (str(e.get("provider") or "").strip().lower(), str(e.get("model") or "").strip(),
            str(e.get("base_url") or "").strip().rstrip("/").lower())


def secret_fields(chain: list[dict[str, Any]]) -> list[str]:
    """Inline credentials in chain entries. `config get` masks them, so rewriting would destroy them."""
    return sorted({k for e in chain if isinstance(e, dict) for k in e if SECRET_FIELDS.match(str(k))})


def build_chain(current: list[dict[str, Any]], primary: dict[str, str] | None,
                tiers: list[dict[str, Any]] = TIERS) -> list[dict[str, Any]]:
    """Tier entries first, then every other current entry in its original order. Deduped; the primary's
    own provider+model is dropped (Hermes skips a fallback that resolves to the backend that just failed).
    Extra fields an existing entry carries (base_url, key_env, ...) are kept."""
    prim = (str((primary or {}).get("provider") or "").lower(), str((primary or {}).get("model") or ""))
    existing = {entry_key(e): e for e in current if isinstance(e, dict) and e.get("provider") and e.get("model")}
    out: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()

    def add(e: dict[str, Any]) -> None:
        k = entry_key(e)
        if k in seen or (k[0], k[1]) == prim:
            return
        seen.add(k)
        out.append(dict(existing.get(k, {}), **e))

    for t in tiers:
        for e in t["entries"]:
            add(e)
    for e in current:
        if isinstance(e, dict) and e.get("provider") and e.get("model"):
            add(e)
    return out


def tier_of(e: dict[str, Any], tiers: list[dict[str, Any]] = TIERS) -> str:
    k = entry_key(e)
    for t in tiers:
        if any(entry_key(x) == k for x in t["entries"]):
            return t["tier"]
    return RESERVE["tier"]


def plan(current: list[dict[str, Any]], primary: dict[str, str] | None, settings: dict[str, Any]) -> dict[str, Any]:
    chain = build_chain(current, primary)
    changes = {k: {"from": settings.get(k), "to": v} for k, v in POLICY.items() if settings.get(k) != v}
    return {
        "primary": primary,
        "chain": [dict(e, tier=tier_of(e)) for e in chain],
        "chain_changed": [entry_key(e) for e in chain] != [entry_key(e) for e in current if isinstance(e, dict)],
        "settings": changes,
        "tiers": [{"tier": t["tier"], "label": t["label"]} for t in TIERS] + [RESERVE],
        "blocked": (f"fallback_providers has inline credential fields ({', '.join(secret_fields(current))}); "
                    "move them to key_env first") if secret_fields(current) else None,
    }


def summarize_check(check: dict[str, Any], chain: list[dict[str, Any]]) -> dict[str, Any]:
    """`hermes fallback check --json` -> tier-labelled summary the Console reads. Error text is already
    redacted by Hermes; it is still trimmed."""
    results = check.get("results") or []
    entries = []
    for i, r in enumerate(results):
        e = chain[i] if i < len(chain) else r
        entries.append({
            "provider": r.get("provider"), "model": r.get("model"), "tier": tier_of(e),
            "status": r.get("status"), "ready": bool(r.get("ready")),
            "error_class": r.get("error_class"), "error": (r.get("error") or "")[:160] or None,
            "latency_ms": r.get("latency_ms"),
        })
    by_tier: dict[str, dict[str, int]] = {}
    for e in entries:
        t = by_tier.setdefault(e["tier"], {"ready": 0, "total": 0})
        t["total"] += 1
        t["ready"] += 1 if e["ready"] else 0
    return {"checked_at": int(time.time()), "live": bool(check.get("live")), "entries": entries,
            "tiers": by_tier, "any_ready": any(e["ready"] for e in entries)}


# --------------------------------------------------------------------------------------------------
# Hermes I/O
# --------------------------------------------------------------------------------------------------

def native(p: str) -> str:
    m = re.match(r"^/([a-zA-Z])/(.*)$", p)  # git-bash /c/Users/... -> C:/Users/...
    return f"{m.group(1).upper()}:/{m.group(2)}" if m else p


def profile_home(arg: str | None) -> Path:
    if arg:
        return Path(native(arg))
    if os.environ.get("HERMES_HOME"):
        return Path(native(os.environ["HERMES_HOME"]))
    name = os.environ.get("HERMES_PROFILE")
    if not name:
        try:
            name = json.loads((AOS / "config.json").read_text(encoding="utf-8")).get("hermes_profile")
        except (OSError, ValueError):
            name = None
    local = Path(os.environ.get("LOCALAPPDATA", "")) / "hermes"
    root = local if local.exists() else Path.home() / ".hermes"
    return root / "profiles" / name if name and name != "default" else root


def hermes_bin() -> str:
    # HERMES_BIN overrides the binary; "|" separates argv parts (tests use "<python>|fake_hermes.py").
    if os.environ.get("HERMES_BIN"):
        return os.environ["HERMES_BIN"]
    found = shutil.which("hermes")
    if found:
        return found
    local = Path(os.environ.get("LOCALAPPDATA", "")) / "hermes" / "bin" / "hermes.exe"
    return str(local) if local.exists() else "hermes"


class Hermes:
    def __init__(self, home: Path):
        self.home = home
        self.env = dict(os.environ, HERMES_HOME=str(home))
        self.env.pop("HERMES_PROFILE", None)

    def run(self, args: list[str], timeout: float = 120, ok_codes: tuple[int, ...] = (0,)) -> str:
        r = subprocess.run([*hermes_bin().split("|"), *args], capture_output=True, text=True, encoding="utf-8",
                           errors="replace", env=self.env, timeout=timeout)
        if r.returncode not in ok_codes:
            detail = "\n".join(x.strip() for x in (r.stderr, r.stdout) if x and x.strip())
            raise RuntimeError(f"hermes {' '.join(args[:3])} failed ({r.returncode}): {detail[-400:]}")
        return r.stdout

    def get_json(self, key: str) -> Any:
        try:
            out = self.run(["config", "get", key, "--json"]).strip()
        except RuntimeError as e:
            if "Config key not set" in str(e):
                return None
            raise
        # Hermes may print notices before the value; parse from the first position that yields JSON.
        for start in range(len(out)):
            if out[start] in "[{\"0123456789-tfn":
                try:
                    return json.loads(out[start:])
                except ValueError:
                    continue
        return None

    def get_many(self, keys: list[str]) -> dict[str, Any]:
        """Each `hermes` start costs ~10 s on this disk; read independent keys concurrently."""
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=len(keys)) as pool:
            return dict(zip(keys, pool.map(self.get_json, keys)))

    def set(self, key: str, value: Any) -> None:
        self.run(["config", "set", key, value if isinstance(value, str) else json.dumps(value)])

    def check(self, live: bool) -> dict[str, Any]:
        out = self.run(["fallback", "check", "--json", *(["--live"] if live else [])], timeout=300, ok_codes=(0, 1))
        return json.loads(out[out.index("{"):])


def dig(d: Any, key: str) -> Any:
    for part in key.split("."):
        if not isinstance(d, dict) or part not in d:
            return None
        d = d[part]
    return d


def read_state(h: Hermes) -> tuple[list[dict[str, Any]], dict[str, str], dict[str, Any]]:
    sections = sorted({"fallback_providers", "model", *(k.split(".")[0] for k in POLICY)})
    got = h.get_many(sections)
    chain = got.get("fallback_providers") or []
    model = got.get("model") or {}
    primary = {"provider": model.get("provider"), "model": model.get("default")} if isinstance(model, dict) else None
    settings = {k: dig(got, k) for k in POLICY}
    return chain, primary, settings


def backup(home: Path) -> Path:
    src = home / "config.yaml"
    dst_dir = home / "backups"
    dst_dir.mkdir(parents=True, exist_ok=True)
    dst = dst_dir / f"config.yaml.bak-fallback-tiers-{time.strftime('%Y%m%d-%H%M%S')}"
    shutil.copy2(src, dst)
    return dst


def apply(h: Hermes, dry_run: bool) -> dict[str, Any]:
    chain, primary, settings = read_state(h)
    p = plan(chain, primary, settings)
    if p["blocked"]:
        return dict(p, applied=False)
    writes: list[tuple[str, Any]] = list((k, v["to"]) for k, v in p["settings"].items())
    if p["chain_changed"]:
        writes.insert(0, ("fallback_providers", [{k: v for k, v in e.items() if k != "tier"} for e in p["chain"]]))
    if dry_run or not writes:
        return dict(p, applied=False, writes=[k for k, _ in writes])
    saved = backup(h.home)
    for k, v in writes:
        h.set(k, v)
    # Read back: what Hermes stored must be what was planned.
    after_chain, _, after_settings = read_state(h)
    want = [entry_key(e) for e in p["chain"]]
    if [entry_key(e) for e in after_chain] != want or any(after_settings.get(k) != v for k, v in POLICY.items()):
        raise RuntimeError(f"read-back mismatch after apply; restore from {saved}")
    return dict(p, applied=True, writes=[k for k, _ in writes], backup=str(saved))


def status(h: Hermes, live: bool) -> dict[str, Any]:
    chain = h.get_json("fallback_providers") or []
    s = summarize_check(h.check(live), chain)
    STATUS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATUS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(s, indent=1), encoding="utf-8")
    os.replace(tmp, STATUS_FILE)
    return s


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("action", choices=["plan", "apply", "status", "api"])
    ap.add_argument("--home", help="Hermes profile home (default: HERMES_HOME or the Console's profile)")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--live", action="store_true", help="status: send one minimal request per entry")
    a = ap.parse_args(argv)
    action, dry, live = a.action, a.dry_run, a.live
    if action == "api":
        req = json.loads(sys.stdin.read() or "{}")
        action, dry, live = req.get("action", "plan"), bool(req.get("dry_run")), bool(req.get("live"))
        if action not in ("plan", "apply", "status"):
            print(json.dumps({"error": f"unknown action {action!r}"}))
            return 2
    h = Hermes(profile_home(a.home))
    try:
        if action == "plan":
            out = plan(*read_state(h))
        elif action == "apply":
            out = apply(h, dry)
        else:
            out = status(h, live)
    except (RuntimeError, subprocess.TimeoutExpired, ValueError) as e:
        print(json.dumps({"error": str(e)}))
        return 1
    print(json.dumps(out, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
