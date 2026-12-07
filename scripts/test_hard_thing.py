"""Tests for scripts/hard_thing.py (the daily hard-thing check-in). Run: python scripts/test_hard_thing.py"""
import datetime as dt
import importlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

T = dt.date(2026, 12, 7)


def d(n: int) -> str:
    return (T - dt.timedelta(days=n)).isoformat()


class HardThingTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["HARD_THING_FILE"] = str(Path(self.tmp.name) / "ht.json")
        import hard_thing
        self.ht = importlib.reload(hard_thing)

    def tearDown(self):
        os.environ.pop("HARD_THING_FILE", None)
        self.tmp.cleanup()

    def state(self, log, since=d(30), kind="do"):
        return {"version": 1, "thing": "Cold shower", "kind": kind, "since": since, "active": True, "log": log}

    def test_unset_invites_once_and_off_silences(self):
        self.assertIn("haven't picked a hard thing", self.ht.summary(self.ht.load(), T)["line"])
        self.assertEqual(self.ht.main(["off"]), 0)
        self.assertEqual(self.ht.summary(self.ht.load(), T)["line"], "")

    def test_set_today_says_day_one(self):
        s = self.state({}, since=T.isoformat())
        out = self.ht.summary(s, T)
        self.assertFalse(out["asks_yesterday"])
        self.assertIn("Make it day one", out["line"])

    def test_asks_about_unlogged_yesterday_with_stake(self):
        s = self.state({d(2): "done", d(3): "done"})
        out = self.ht.summary(s, T)
        self.assertTrue(out["asks_yesterday"])
        self.assertIn("Did you do it?", out["line"])
        self.assertIn("3 days straight", out["line"])

    def test_rest_bridges_but_does_not_count(self):
        s = self.state({d(1): "done", d(2): "rest", d(3): "done"})
        self.assertEqual(self.ht.current(s, T), 2)

    def test_missed_resets_and_best_survives(self):
        s = self.state({d(1): "missed", d(2): "done", d(3): "done", d(4): "done"})
        out = self.ht.summary(s, T)
        self.assertEqual(out["streak"], 0)
        self.assertEqual(out["best"], 3)
        self.assertIn("best run was 3 days", out["line"])

    def test_done_today_and_milestone(self):
        log = {d(i): "done" for i in range(7)}
        out = self.ht.summary(self.state(log), T)
        self.assertEqual(out["streak"], 7)
        self.assertIn("full week", out["line"])

    def test_quit_kind_phrasing(self):
        s = self.state({d(2): "done"}, kind="quit")
        self.assertIn("Did you stay off it?", self.ht.summary(s, T)["line"])

    def test_cli_round_trip_and_rest_limit(self):
        ht = self.ht
        self.assertEqual(ht.main(["set", "Ship", "one", "thing"]), 0)
        self.assertEqual(ht.main(["done"]), 0)
        s = json.loads(Path(os.environ["HARD_THING_FILE"]).read_text(encoding="utf-8"))
        self.assertEqual(s["log"][dt.date.today().isoformat()], "done")
        self.assertEqual(ht.main(["rest", "--yesterday"]), 0)
        self.assertEqual(ht.main(["rest", "--date", (dt.date.today() - dt.timedelta(days=3)).isoformat()]), 1)
        self.assertEqual(ht.main(["undo"]), 0)
        self.assertNotIn(dt.date.today().isoformat(), ht.load()["log"])

    def test_corrupt_file_does_not_crash(self):
        Path(os.environ["HARD_THING_FILE"]).write_text("{not json", encoding="utf-8")
        self.assertIn("haven't picked", self.ht.summary(self.ht.load(), T)["line"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
