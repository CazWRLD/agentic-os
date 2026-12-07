#!/usr/bin/env python3
"""The Hard Thing: one daily commitment, a streak, and a check-in that lives in the morning brief.

You pick one hard thing (or one thing to stay off). Each day is logged as done, missed or rest.
The brief asks about yesterday when it isn't logged yet, otherwise it says the streak and today's
target. Manual only: nothing is read from or sent to any service. State is one local JSON file,
~/.hermes/agentic-os/hard-thing.json (override with HARD_THING_FILE).

  python hard_thing.py set "Cold shower before coffee"     pick the hard thing (resets nothing)
  python hard_thing.py set "Doomscrolling" --quit          a thing to stay off instead
  python hard_thing.py done [--yesterday | --date D]       log it done
  python hard_thing.py miss [--yesterday | --date D]       log it missed (the streak resets)
  python hard_thing.py rest [--yesterday | --date D]       a planned rest day: holds the streak, one per 7 days
  python hard_thing.py undo [--yesterday | --date D]       clear that day's entry
  python hard_thing.py status [--json]                     the line the brief would say
  python hard_thing.py off                                 stop asking (history is kept)

Standard library only.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
from pathlib import Path

FILE = Path(os.environ.get("HARD_THING_FILE") or Path.home() / ".hermes" / "agentic-os" / "hard-thing.json")
STATES = ("done", "missed", "rest")
MILESTONES = (3, 7, 14, 21, 30, 50, 66, 100, 150, 200, 365, 500, 1000)
REST_WINDOW = 7  # at most one rest day in any 7-day window


def load() -> dict:
    try:
        s = json.loads(FILE.read_text(encoding="utf-8"))
        if isinstance(s, dict):
            s.setdefault("log", {})
            return s
    except (OSError, ValueError):
        pass
    return {"version": 1, "thing": None, "kind": "do", "since": None, "active": False, "log": {}}


def save(s: dict) -> None:
    FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(s, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, FILE)


def day(d: dt.date) -> str:
    return d.isoformat()


# -- streak math -------------------------------------------------------------------------------

def run_ending(log: dict, end: dt.date, since: dt.date | None) -> int:
    """Done days in the unbroken run that ends on `end`. Rest days hold the run without adding to it."""
    n, d = 0, end
    while since is None or d >= since:
        st = log.get(day(d))
        if st == "done":
            n += 1
        elif st != "rest":
            break
        d -= dt.timedelta(days=1)
    return n


def current(s: dict, today: dt.date) -> int:
    """Today's streak. An unlogged today doesn't break it; a missed today does."""
    log, since = s["log"], since_of(s)
    st = log.get(day(today))
    if st == "missed":
        return 0
    if st in ("done", "rest"):
        return run_ending(log, today, since)
    return run_ending(log, today - dt.timedelta(days=1), since)


def best(s: dict, today: dt.date) -> int:
    log, since = s["log"], since_of(s)
    if not log:
        return 0
    start = since or min(dt.date.fromisoformat(k) for k in log)
    top, n, d = 0, 0, start
    while d <= today:
        st = log.get(day(d))
        if st == "done":
            n += 1
        elif st != "rest" and not (d == today and st is None):
            n = 0
        top = max(top, n)
        d += dt.timedelta(days=1)
    return top


def since_of(s: dict) -> dt.date | None:
    return dt.date.fromisoformat(s["since"]) if s.get("since") else None


def rest_conflict(s: dict, d: dt.date) -> str | None:
    for i in range(1, REST_WINDOW):
        for other in (d - dt.timedelta(days=i), d + dt.timedelta(days=i)):
            if s["log"].get(day(other)) == "rest":
                return day(other)
    return None


# -- what Celeste says -------------------------------------------------------------------------

def days(n: int) -> str:
    return f"{n} day{'' if n == 1 else 's'}"


def milestone_note(n: int) -> str:
    if n not in MILESTONES:
        return ""
    if n == 7:
        return " That's a full week."
    if n == 30:
        return " That's a month straight."
    if n == 365:
        return " That's a year. Take a bow."
    return f" {n} is a milestone."


def summary(s: dict, today: dt.date | None = None) -> dict:
    today = today or dt.date.today()
    if not s.get("thing"):
        if s.get("active") is False and s.get("declined"):
            return {"active": False, "thing": None, "line": ""}
        return {"active": False, "thing": None, "line": "One more thing: you haven't picked a hard thing yet. Name one and I'll hold you to it every morning."}
    if not s.get("active", True):
        return {"active": False, "thing": s["thing"], "line": ""}
    log, since = s["log"], since_of(s)
    yest = today - dt.timedelta(days=1)
    t_state, y_state = log.get(day(today)), log.get(day(yest))
    streak, top = current(s, today), best(s, today)
    quit_ = s.get("kind") == "quit"
    thing = s["thing"].rstrip(". ")
    if len(thing) > 1 and thing[0].isupper() and thing[1].islower():
        thing = thing[0].lower() + thing[1:]  # it's said mid-sentence; leave acronyms alone
    target = f"staying off {thing}" if quit_ else thing
    ask = "Did you stay off it?" if quit_ else "Did you do it?"
    y_open = y_state is None and (since is None or yest >= since)

    if t_state == "done":
        line = f"Hard thing's already done today, {target}. Streak's at {days(streak)}." + milestone_note(streak)
    elif t_state == "rest":
        line = f"Today's a rest day. Your {days(streak)} streak holds."
    elif t_state == "missed":
        line = f"Today's marked missed. Best run is {days(top)}, and tomorrow is day one."
    elif y_open:
        if_done = run_ending({**log, day(yest): "done"}, yest, since)
        stake = "Say yes and day one is on the board." if if_done == 1 else f"Say yes and that's {days(if_done)} straight."
        line = f"Yesterday's hard thing was {target}. {ask} {stake}"
    elif streak:
        line = f"Streak's at {days(streak)}." + milestone_note(streak) + f" Today's hard thing is {target}; go make it {streak + 1}."
    elif top:
        line = f"Streak's reset, best run was {days(top)}. Today's hard thing is {target}. Make it day one."
    else:
        line = f"Today's hard thing is {target}. Make it day one."
    return {"active": True, "thing": s["thing"], "kind": s.get("kind", "do"), "today": t_state, "yesterday": y_state,
            "asks_yesterday": t_state is None and y_open, "streak": streak, "best": top, "since": s.get("since"), "line": line}


def log_reply(s: dict, d: dt.date, state: str, today: dt.date) -> str:
    when = "today" if d == today else "yesterday" if d == today - dt.timedelta(days=1) else d.strftime("%b %d").replace(" 0", " ")
    n = current(s, today)
    if state == "done":
        return f"Logged {when}. Streak's at {days(n)}." + milestone_note(n)
    if state == "rest":
        return f"Rest day logged for {when}. Streak holds at {days(n)}."
    return f"Marked {when} missed. Best run is {days(best(s, today))}; next one starts fresh."


# -- cli ------------------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("set")
    p.add_argument("thing", nargs="+")
    p.add_argument("--quit", action="store_true", help="a thing to stay off, not a thing to do")
    for name in ("done", "miss", "rest", "undo"):
        p = sub.add_parser(name)
        g = p.add_mutually_exclusive_group()
        g.add_argument("--yesterday", action="store_true")
        g.add_argument("--date")
    p = sub.add_parser("status")
    p.add_argument("--json", action="store_true")
    sub.add_parser("off")
    a = ap.parse_args(argv)

    today = dt.date.today()
    s = load()
    if a.cmd == "set":
        thing = " ".join(a.thing).strip()
        if not thing:
            print("Name the hard thing.", file=sys.stderr)
            return 2
        s.update(thing=thing, kind="quit" if a.quit else "do", active=True)
        s["since"] = s.get("since") or day(today)
        save(s)
        print(summary(s, today)["line"])
        return 0
    if a.cmd == "off":
        s["active"] = False
        s["declined"] = not s.get("thing")
        save(s)
        print("Okay, I'll stop asking. Your history is kept.")
        return 0
    if a.cmd == "status":
        out = summary(s, today)
        print(json.dumps(out, ensure_ascii=False) if a.json else (out["line"] or "No hard thing set."))
        return 0

    if not s.get("thing"):
        print("No hard thing set yet. Run: hard_thing.py set \"<the thing>\"", file=sys.stderr)
        return 2
    try:
        d = dt.date.fromisoformat(a.date) if a.date else today - dt.timedelta(days=1) if a.yesterday else today
    except ValueError:
        print(f"Bad date: {a.date} (use YYYY-MM-DD)", file=sys.stderr)
        return 2
    if d > today:
        print("Can't log the future.", file=sys.stderr)
        return 2
    if a.cmd == "undo":
        s["log"].pop(day(d), None)
        save(s)
        print(summary(s, today)["line"])
        return 0
    state = {"done": "done", "miss": "missed", "rest": "rest"}[a.cmd]
    if state == "rest" and s["log"].get(day(d)) != "rest":
        clash = rest_conflict(s, d)
        if clash:
            print(f"Already had a rest day on {clash}; one per {REST_WINDOW} days.", file=sys.stderr)
            return 1
    s["log"][day(d)] = state
    if s.get("since") and d < dt.date.fromisoformat(s["since"]):
        s["since"] = day(d)
    save(s)
    print(log_reply(s, d, state, today))
    return 0


if __name__ == "__main__":
    sys.exit(main())
