"""Tests for scripts/model_backups.py's pure parts (no Hermes needed).

Run: python scripts/test_model_backups.py
"""
from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("model_backups", Path(__file__).with_name("model_backups.py"))
assert spec and spec.loader
mb = importlib.util.module_from_spec(spec)
sys.modules["model_backups"] = mb
spec.loader.exec_module(mb)


def r(**kw):
    base = {"ready": False, "configured": True, "auth_ready": True, "inference_ready": None, "error_class": "", "error": ""}
    base.update(kw)
    return base


class StatusOf(unittest.TestCase):
    def test_ready_live_and_static(self):
        self.assertEqual(mb.status_of(r(ready=True, inference_ready=True)), "working")
        self.assertEqual(mb.status_of(r(ready=True, inference_ready=None)), "unchecked")

    def test_hermes_classes(self):
        cases = {
            "live_auth": "auth_invalid", "live_auth_permanent": "auth_invalid", "live_billing": "no_credits",
            "live_rate_limit": "rate_limited", "live_upstream_rate_limit": "rate_limited", "live_overloaded": "rate_limited",
            "live_timeout": "timeout", "live_model_not_found": "model_unavailable", "model_mismatch": "model_unavailable",
            "live_model_entitlement": "no_access", "config": "misconfigured", "live_server_error": "error",
        }
        for cls, want in cases.items():
            self.assertEqual(mb.status_of(r(error_class=cls)), want, cls)

    def test_missing_vs_refused_credentials(self):
        self.assertEqual(mb.status_of(r(error_class="auth", error="No usable credentials found for gemini.")), "not_configured")
        self.assertEqual(mb.status_of(r(error_class="auth", configured=False, error="unknown provider")), "not_configured")
        self.assertEqual(mb.status_of(r(error_class="auth", error="Nous refresh token was revoked")), "auth_invalid")

    def test_unknown_class_falls_back_to_text(self):
        self.assertEqual(mb.status_of(r(error_class="live_weird", error="HTTP 401 Unauthorized")), "auth_invalid")
        self.assertEqual(mb.status_of(r(error_class="live_weird", error="Error code: 402")), "no_credits")
        self.assertEqual(mb.status_of(r(error_class="live_weird", error="The read operation timed out")), "timeout")
        self.assertEqual(mb.status_of(r(error_class="live_weird", error="boom")), "error")


class Primary(unittest.TestCase):
    def test_primary_entry(self):
        self.assertEqual(mb.primary_entry({"model": {"provider": "anthropic", "default": "claude-opus-5-5"}}),
                         {"provider": "anthropic", "model": "claude-opus-5-5"})
        self.assertEqual(mb.primary_entry({"model": {"provider": "custom", "default": "m", "base_url": "http://x/v1"}})["base_url"],
                         "http://x/v1")
        self.assertIsNone(mb.primary_entry({"model": "bare-name"}))
        self.assertIsNone(mb.primary_entry({}))


class Scrub(unittest.TestCase):
    def test_removes_key_shapes(self):
        key = "sk-or-v1-" + "ab" * 32
        out = mb.scrub(f"Error code: 401 - invalid key {key} Bearer abc.def AIza{'x' * 35} ak_{'y' * 40}")
        self.assertNotIn("ab" * 10, out)
        self.assertNotIn("x" * 20, out)
        self.assertNotIn("y" * 20, out)
        self.assertNotIn("abc.def", out)
        self.assertIn("401", out)

    def test_limits_length(self):
        self.assertLessEqual(len(mb.scrub("a " * 500)), 220)


if __name__ == "__main__":
    unittest.main(verbosity=2)
