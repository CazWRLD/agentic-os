"""Tests for scripts/habits.py (the habit tracker behind the morning brief) and the hard_thing.py
voice shim. Run: python scripts/test_habits.py"""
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

T = dt.date(2026, 12, 7)  # a Monday


def d(n: int) -> str:
    return (T - dt.timedelta(days=n)).isoformat()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["HABITS_FILE"] = str(Path(self.tmp.name) / "habits.json")
        os.environ["HARD_THING_FILE"] = str(Path(self.tmp.name) / "hard-thing.json")
        import habits
        import hard_thing
        self.hb = importlib.reload(habits)
        self.ht = importlib.reload(hard_thing)

    def tearDown(self):
        os.environ.pop("HABITS_FILE", None)
        os.environ.pop("HARD_THING_FILE", None)
        self.tmp.cleanup()

    def habit(self, s, name="Read", start=d(30), **kw):
        h = self.hb.make_habit(s, name, start=start, **kw)
        s["habits"].append(h)
        return h

    def keystone_state(self, log, since=d(30), kind="build"):
        s = self.hb.empty()
        h = self.habit(s, "Cold shower", start=since, kind=kind, keystone=True)
        s["log"][h["id"]] = {k: {"s": v} for k, v in log.items()}
        return s, h


class KeystoneTest(Base):
    def test_unset_invites_once_and_off_silences(self):
        self.assertIn("haven't picked a hard thing", self.hb.brief(self.hb.load(), T)["line"])
        self.assertEqual(self.ht.main(["off"]), 0)
        self.assertEqual(self.hb.brief(self.hb.load(), T)["line"], "")

    def test_asks_about_unlogged_yesterday_with_stake(self):
        s, _ = self.keystone_state({d(2): "done", d(3): "done"})
        out = self.hb.brief(s, T)
        self.assertTrue(out["asks_yesterday"])
        self.assertIn("Did you do it?", out["line"])
        self.assertIn("3 days straight", out["line"])

    def test_rest_bridges_but_does_not_count(self):
        s, h = self.keystone_state({d(1): "done", d(2): "rest", d(3): "done"})
        self.assertEqual(self.hb.streak(s, h, T), 2)

    def test_missed_resets_and_best_survives(self):
        s, h = self.keystone_state({d(1): "missed", d(2): "done", d(3): "done", d(4): "done"})
        st = self.hb.stats(s, h, T)
        self.assertEqual((st["streak"], st["best"]), (0, 3))
        self.assertIn("best run was 3 days", self.hb.keystone_line(s, h, T))

    def test_done_today_and_milestone(self):
        s, h = self.keystone_state({d(i): "done" for i in range(7)})
        self.assertIn("full week", self.hb.keystone_line(s, h, T))

    def test_quit_phrasing(self):
        s, h = self.keystone_state({d(2): "done"}, kind="quit")
        self.assertIn("Did you stay off it?", self.hb.keystone_line(s, h, T))

    def test_legacy_file_migrates(self):
        Path(os.environ["HARD_THING_FILE"]).write_text(json.dumps(
            {"thing": "Ship one thing", "kind": "do", "since": d(5), "active": True, "log": {d(1): "done", d(2): "done"}}), encoding="utf-8")
        s = self.hb.load()
        h = s["habits"][0]
        self.assertTrue(h["keystone"])
        self.assertEqual(self.hb.streak(s, h, T), 2)

    def test_shim_cli_round_trip_and_rest_limit(self):
        ht, today = self.ht, dt.date.today()
        self.assertEqual(ht.main(["set", "Ship", "one", "thing"]), 0)
        self.assertEqual(ht.main(["done"]), 0)
        s = self.hb.load()
        hid = s["habits"][0]["id"]
        self.assertEqual(self.hb.status(s, s["habits"][0], today, today), "done")
        self.assertEqual(ht.main(["rest", "--yesterday"]), 0)
        self.assertEqual(ht.main(["rest", "--date", (today - dt.timedelta(days=3)).isoformat()]), 1)
        self.assertEqual(ht.main(["undo"]), 0)
        self.assertNotIn(today.isoformat(), self.hb.load()["log"][hid])

    def test_corrupt_file_does_not_crash(self):
        Path(os.environ["HABITS_FILE"]).write_text("{not json", encoding="utf-8")
        self.assertIn("haven't picked", self.hb.brief(self.hb.load(), T)["line"])


class HabitTest(Base):
    def test_count_goal_partial_then_done(self):
        s = self.hb.empty()
        h = self.habit(s, "Water", unit="count", goal=8)
        self.assertIn("3 of 8", self.hb.act(s, h, "inc", T, T, 3))
        self.assertEqual(self.hb.status(s, h, T, T), "partial")
        self.hb.act(s, h, "inc", T, T, 5)
        self.assertEqual(self.hb.status(s, h, T, T), "done")

    def test_quit_limit_and_golden_rule(self):
        s = self.hb.empty()
        h = self.habit(s, "Doomscrolling", kind="quit", unit="minutes", limit=30, rule={"cue": "bored in bed", "routine": "read five pages"})
        self.hb.act(s, h, "slip", T, T, 20)
        self.assertEqual(self.hb.status(s, h, T, T), "done")
        out = self.hb.act(s, h, "slip", T, T, 20)
        self.assertEqual(self.hb.status(s, h, T, T), "missed")
        self.assertIn("read five pages", out)

    def test_checklist_steps(self):
        s = self.hb.empty()
        h = self.habit(s, "Morning routine", steps=["stretch", "make bed"])
        self.hb.act(s, h, "step", T, T, step="stretch")
        self.assertEqual(self.hb.status(s, h, T, T), "partial")
        self.hb.act(s, h, "step", T, T, step="bed")
        self.assertEqual(self.hb.status(s, h, T, T), "done")

    def test_weekday_schedule_skips_off_days(self):
        s = self.hb.empty()
        h = self.habit(s, "Gym", schedule={"type": "weekdays", "days": [0, 2, 4]})  # mon wed fri
        for n in (3, 5, 7):  # fri, wed, mon before T
            s["log"].setdefault(h["id"], {})[d(n)] = {"v": 1}
        self.assertEqual(self.hb.status(s, h, T - dt.timedelta(days=1), T), "off")
        self.assertEqual(self.hb.streak(s, h, T), 3)

    def test_per_week_streak_counts_weeks(self):
        s = self.hb.empty()
        h = self.habit(s, "Run", start=d(21), schedule={"type": "per_week", "n": 2})
        for n in (2, 4, 9, 11):  # two in each of the last two full weeks
            s["log"].setdefault(h["id"], {})[d(n)] = {"v": 1}
        self.assertEqual(self.hb.streak(s, h, T), 2)
        self.assertEqual(self.hb.stats(s, h, T)["unit"], "weeks")

    def test_every_n_days(self):
        s = self.hb.empty()
        h = self.habit(s, "Water plants", start=d(6), schedule={"type": "every", "n": 3})
        self.assertTrue(self.hb.scheduled(h, T))  # 6 days after start
        self.assertFalse(self.hb.scheduled(h, T - dt.timedelta(days=1)))

    def test_vacation_freezes_streak(self):
        s = self.hb.empty()
        h = self.habit(s, "Read")
        for n in (4, 5):
            s["log"].setdefault(h["id"], {})[d(n)] = {"v": 1}
        s["vacations"].append({"from": d(3), "to": d(1)})
        self.assertEqual(self.hb.streak(s, h, T), 2)
        s["vacations"].append({"from": T.isoformat(), "to": None})
        self.assertIn("vacation", self.hb.brief(s, T)["line"])

    def test_never_miss_twice_and_unlogged_in_brief(self):
        s = self.hb.empty()
        a, b = self.habit(s, "Read"), self.habit(s, "Stretch")
        s["log"][a["id"]] = {d(1): {"s": "missed", "why": "late meeting"}}
        line = self.hb.brief(s, T)["line"]
        self.assertIn("Never miss twice: read slipped", line)
        self.assertIn("didn't close stretch", line)
        self.assertEqual(self.hb.stats(s, a, T)["whys"][0]["why"], "late meeting")

    def test_awards_said_once(self):
        s = self.hb.empty()
        h = self.habit(s, "Read", start=T.isoformat())
        self.assertIn("first check-in", self.hb.act(s, h, "done", T, T))
        self.hb.act(s, h, "undo", T, T)
        self.assertNotIn("Unlocked", self.hb.act(s, h, "done", T, T))

    def test_weak_weekday_pattern(self):
        s = self.hb.empty()
        h = self.habit(s, "Read", start=d(55))
        for n in range(1, 56):
            day = T - dt.timedelta(days=n)
            s["log"].setdefault(h["id"], {})[day.isoformat()] = {"s": "missed"} if day.weekday() == 0 else {"v": 1}
        self.assertEqual(self.hb.stats(s, h, T)["weak_day"]["day"], "mon")

    def test_evening_lists_open(self):
        s = self.hb.empty()
        h = self.habit(s, "Water", unit="count", goal=8)
        self.habit(s, "Read")
        self.hb.act(s, h, "inc", T, T, 3)
        self.assertIn("water at 3 of 8", self.hb.evening(s, T))

    def test_reminders_fire_once(self):
        s = self.hb.empty()
        self.habit(s, "Read", start=T.isoformat(), reminders=["09:00"])
        now = dt.datetime(T.year, T.month, T.day, 9, 5)
        self.assertEqual(len(self.hb.due(s, now)), 1)
        self.assertEqual(len(self.hb.due(s, now)), 0)

    def test_api_add_log_view(self):
        r = self.hb.api({"action": "add", "habit": {"name": "Water", "unit": "count", "goal": 8}}, T)
        self.assertTrue(r["ok"])
        r = self.hb.api({"action": "log", "id": "water", "op": "inc", "value": 8}, T)
        self.assertTrue(r["ok"], r.get("error"))
        self.assertEqual(r["habits"][0]["today"]["status"], "done")
        self.assertFalse(self.hb.api({"action": "log", "id": "nope"}, T)["ok"])
        self.assertFalse(self.hb.api({"action": "add", "habit": {"name": "Bad", "unit": "count", "goal": 0}}, T)["ok"])

    def test_future_rejected_and_fuzzy_names(self):
        s = self.hb.empty()
        self.habit(s, "Read 20 pages")
        self.habit(s, "Reach out to a friend")
        with self.assertRaises(self.hb.HabitError):
            self.hb.find(s, "rea")
        self.assertEqual(self.hb.find(s, "pages")["name"], "Read 20 pages")
        with self.assertRaises(self.hb.HabitError):
            self.hb.act(s, s["habits"][0], "done", T + dt.timedelta(days=1), T)


if __name__ == "__main__":
    unittest.main(verbosity=2)
