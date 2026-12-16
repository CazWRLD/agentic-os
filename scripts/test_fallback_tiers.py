"""Tests for scripts/fallback_tiers.py. Run: python scripts/test_fallback_tiers.py

Uses a fake `hermes` (config in a JSON file inside a temp profile home), so nothing touches the real
profile, sends a model request, or needs credentials.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fallback_tiers as ft  # noqa: E402

CURRENT = [
    {"provider": "openrouter", "model": "anthropic/claude-sonnet-5.5"},
    {"provider": "nous", "model": "openai/gpt-6-astra-pro"},
    {"provider": "custom", "model": "abliterated-model-large-flash", "base_url": "https://api.abliteration.ai/v1",
     "key_env": "ABLIT_KEY"},
    {"provider": "openai-codex", "model": "gpt-6-luna"},
    {"provider": "nous", "model": "openai/gpt-6-astra-pro"},  # duplicate
]
PRIMARY = {"provider": "anthropic", "model": "claude-opus-5-5"}

FAKE = textwrap.dedent(r'''
    import json, os, sys
    home = os.environ["HERMES_HOME"]
    path = os.path.join(home, "cfg.json")
    cfg = json.load(open(path))
    a = sys.argv[1:]
    def dig(d, key):
        for p in key.split("."):
            if not isinstance(d, dict) or p not in d: return None
            d = d[p]
        return d
    if a[:2] == ["config", "get"]:
        print("notice: noise on stdout", file=sys.stderr)
        v = dig(cfg, a[2])
        if v is None:
            print("Config key not set: " + a[2]); sys.exit(1)
        print(json.dumps(v))
    elif a[:2] == ["config", "set"]:
        key, raw = a[2], a[3]
        try: val = json.loads(raw)
        except ValueError: val = raw
        if os.environ.get("FAKE_DROP") == key: val = None
        d = cfg
        parts = key.split(".")
        for p in parts[:-1]: d = d.setdefault(p, {})
        d[parts[-1]] = val
        json.dump(cfg, open(path, "w"))
        open(os.path.join(home, "sets.log"), "a").write(key + "\n")
    elif a[:2] == ["fallback", "check"]:
        res = [{"provider": e["provider"], "model": e["model"], "ready": e["provider"] == "gemini",
                "status": "ready" if e["provider"] == "gemini" else "live_auth", "error_class": None,
                "error": None if e["provider"] == "gemini" else "Error code: 401 - API key expired.",
                "latency_ms": 900} for e in cfg.get("fallback_providers", [])]
        print(json.dumps({"profile": "t", "live": "--live" in a, "ready": False, "results": res}))
        sys.exit(1)
    else:
        sys.exit(2)
''')


class Planning(unittest.TestCase):
    def test_tiers_first_reserve_keeps_order_and_fields(self):
        chain = ft.build_chain(CURRENT, PRIMARY)
        self.assertEqual([(e["provider"], e["model"]) for e in chain], [
            ("openrouter", "anthropic/claude-sonnet-5.5"),
            ("gemini", "gemini-3.8-flash"),
            ("openrouter", "google/gemini-3.8-flash"),
            ("nous", "openai/gpt-6-astra-pro"),
            ("custom", "abliterated-model-large-flash"),
            ("openai-codex", "gpt-6-luna"),
        ])
        ablit = chain[4]
        self.assertEqual(ablit["key_env"], "ABLIT_KEY")
        self.assertEqual(ablit["base_url"], "https://api.abliteration.ai/v1")
        self.assertEqual([ft.tier_of(e) for e in chain], ["backup", "burst", "burst", "reserve", "reserve", "reserve"])

    def test_primary_never_its_own_fallback(self):
        chain = ft.build_chain([{"provider": "anthropic", "model": "claude-opus-5-5"}], PRIMARY)
        self.assertNotIn(("anthropic", "claude-opus-5-5"), [(e["provider"], e["model"]) for e in chain])

    def test_idempotent(self):
        once = ft.build_chain(CURRENT, PRIMARY)
        self.assertEqual(ft.build_chain(once, PRIMARY), once)
        p = ft.plan(once, PRIMARY, dict(ft.POLICY))
        self.assertFalse(p["chain_changed"])
        self.assertEqual(p["settings"], {})

    def test_inline_secret_blocks(self):
        p = ft.plan([{"provider": "custom", "model": "x", "api_key": "***"}], PRIMARY, {})
        self.assertIn("api_key", p["blocked"])

    def test_summary_labels_tiers(self):
        chain = ft.build_chain(CURRENT, PRIMARY)
        check = {"live": True, "results": [{"provider": e["provider"], "model": e["model"], "ready": i == 1,
                                            "status": "ready" if i == 1 else "live_auth", "error": "x" * 400}
                                           for i, e in enumerate(chain)]}
        s = ft.summarize_check(check, chain)
        self.assertTrue(s["any_ready"])
        self.assertEqual(s["tiers"]["burst"], {"ready": 1, "total": 2})
        self.assertEqual(s["tiers"]["backup"], {"ready": 0, "total": 1})
        self.assertLessEqual(len(s["entries"][0]["error"]), 160)

    def test_native_paths(self):
        self.assertEqual(ft.native("/c/Users/x/profiles/jarvis"), "C:/Users/x/profiles/jarvis")
        self.assertEqual(ft.native("C:\\a"), "C:\\a")


class AgainstFakeHermes(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name) / "profiles" / "t"
        self.home.mkdir(parents=True)
        (self.home / "config.yaml").write_text("model: {}\n", encoding="utf-8")
        cfg = {"model": {"provider": "anthropic", "default": "claude-opus-5-5"}, "fallback_providers": CURRENT,
               "compression": {"threshold": 0.5}}
        (self.home / "cfg.json").write_text(json.dumps(cfg))
        fake = Path(self.tmp.name) / "fake_hermes.py"
        fake.write_text(FAKE)
        self.env = {"HERMES_BIN": f"{sys.executable}|{fake}", "AGENTIC_OS_HOME": str(Path(self.tmp.name) / "aos")}
        self._old = {k: os.environ.get(k) for k in [*self.env, "FAKE_DROP"]}
        os.environ.update(self.env)
        ft.STATUS_FILE = Path(self.env["AGENTIC_OS_HOME"]) / "fallback-status.json"
        self.h = ft.Hermes(self.home)

    def tearDown(self):
        for k, v in self._old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    def cfg(self):
        return json.loads((self.home / "cfg.json").read_text())

    def test_dry_run_writes_nothing(self):
        before = self.cfg()
        out = ft.apply(self.h, dry_run=True)
        self.assertFalse(out["applied"])
        self.assertIn("fallback_providers", out["writes"])
        self.assertEqual(self.cfg(), before)
        self.assertFalse((self.home / "backups").exists())

    def test_apply_backs_up_writes_and_reads_back(self):
        out = ft.apply(self.h, dry_run=False)
        self.assertTrue(out["applied"])
        self.assertTrue(Path(out["backup"]).exists())
        cfg = self.cfg()
        self.assertEqual(cfg["fallback_providers"][0]["model"], "anthropic/claude-sonnet-5.5")
        self.assertEqual(cfg["fallback_providers"][1]["provider"], "gemini")
        self.assertNotIn("tier", cfg["fallback_providers"][0])
        self.assertEqual(cfg["agent"]["api_max_retries"], 2)
        self.assertEqual(cfg["fallback"]["min_switch_reset_seconds"], 90)
        self.assertEqual(cfg["compression"]["threshold"], 0.3)
        self.assertEqual(cfg["compression"]["proactive_prune_tokens"], 80000)
        self.assertEqual(cfg["auxiliary"]["compression"]["fallback_chain"][0]["provider"], "gemini")
        # Second run: nothing left to do, no second backup.
        again = ft.apply(self.h, dry_run=False)
        self.assertFalse(again["applied"])
        self.assertEqual(again["writes"], [])
        self.assertEqual(len(list((self.home / "backups").iterdir())), 1)

    def test_apply_detects_bad_readback(self):
        os.environ["FAKE_DROP"] = "fallback.min_switch_reset_seconds"
        self.h = ft.Hermes(self.home)  # Hermes snapshots the environment at construction
        with self.assertRaises(RuntimeError) as cm:
            ft.apply(self.h, dry_run=False)
        self.assertIn("restore from", str(cm.exception))

    def test_status_caches_tiered_result(self):
        ft.apply(self.h, dry_run=False)
        s = ft.status(self.h, live=True)
        self.assertTrue(s["live"])
        self.assertTrue(s["any_ready"])
        self.assertEqual(s["entries"][1]["tier"], "burst")
        cached = json.loads(ft.STATUS_FILE.read_text())
        self.assertEqual(cached["tiers"], s["tiers"])
        self.assertNotIn("key", json.dumps(cached).lower().replace("api key expired", ""))


if __name__ == "__main__":
    unittest.main(verbosity=2)
