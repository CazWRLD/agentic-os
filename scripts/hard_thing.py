#!/usr/bin/env python3
"""The Hard Thing: the one keystone habit the morning brief always leads with.

It now lives in the habit tracker (scripts/habits.py, ~/.hermes/agentic-os/habits.json) as the habit
marked keystone; this file keeps the original voice commands working.

  python hard_thing.py set "Cold shower before coffee"     pick the hard thing (history is kept)
  python hard_thing.py set "Doomscrolling" --quit          a thing to stay off instead
  python hard_thing.py done|miss|rest|undo [--yesterday | --date D] [--why "..."]
  python hard_thing.py status [--json]                     the line the brief would say
  python hard_thing.py off                                 stop asking (history is kept)

Standard library only.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import habits as hb  # noqa: E402


def keystone(s: dict) -> dict | None:
    return next((h for h in s["habits"] if h["keystone"]), None)


def summary(s: dict, today: dt.date | None = None) -> dict:
    today = today or dt.date.today()
    h = keystone(s)
    if not h:
        line = hb.brief(s, today)["line"] if not hb.active(s) else ""
        return {"active": False, "thing": None, "line": line}
    if h["archived"]:
        return {"active": False, "thing": h["name"], "line": ""}
    st = hb.stats(s, h, today)
    return {"active": True, "thing": h["name"], "kind": "quit" if h["kind"] == "quit" else "do",
            "today": hb.status(s, h, today, today), "streak": st["streak"], "best": st["best"],
            "line": hb.keystone_line(s, h, today)}


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("set")
    p.add_argument("thing", nargs="+")
    p.add_argument("--quit", action="store_true")
    for name in ("done", "miss", "rest", "undo"):
        p = sub.add_parser(name)
        g = p.add_mutually_exclusive_group()
        g.add_argument("--yesterday", action="store_true")
        g.add_argument("--date")
        p.add_argument("--why", default="")
    p = sub.add_parser("status")
    p.add_argument("--json", action="store_true")
    sub.add_parser("off")
    a = ap.parse_args(argv)

    today = dt.date.today()
    s = hb.load()
    h = keystone(s)
    if a.cmd == "set":
        thing = " ".join(a.thing).strip()
        if not thing:
            print("Name the hard thing.", file=sys.stderr)
            return 2
        kind = "quit" if a.quit else "build"
        if h:
            h.update(name=thing, kind=kind, archived=False)
        else:
            h = hb.make_habit(s, thing, kind=kind, keystone=True)
            for o in s["habits"]:
                o["keystone"] = False
            s["habits"].append(h)
        s["declined"] = False
        hb.save(s)
        print(hb.keystone_line(s, h, today))
        return 0
    if a.cmd == "off":
        if h:
            h["archived"] = True
        else:
            s["declined"] = True
        hb.save(s)
        print("Okay, I'll stop asking. Your history is kept.")
        return 0
    if a.cmd == "status":
        out = summary(s, today)
        print(json.dumps(out, ensure_ascii=False) if a.json else (out["line"] or "No hard thing set."))
        return 0
    if not h or h["archived"]:
        print("No hard thing set yet. Run: hard_thing.py set \"<the thing>\"", file=sys.stderr)
        return 2
    try:
        d = dt.date.fromisoformat(a.date) if a.date else today - dt.timedelta(days=1) if a.yesterday else today
        reply = hb.act(s, h, a.cmd, d, today, why=a.why)
    except ValueError:
        print(f"Bad date: {a.date} (use YYYY-MM-DD)", file=sys.stderr)
        return 2
    except hb.HabitError as e:
        print(str(e), file=sys.stderr)
        return 1
    hb.save(s)
    print(reply)
    return 0


if __name__ == "__main__":
    sys.exit(main())
