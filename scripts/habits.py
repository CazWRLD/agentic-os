#!/usr/bin/env python3
"""Habits: everything you're building or breaking, logged by voice or on the Habits page, and said
back to you in the morning brief. Manual only: nothing is read from or sent to any service.
State is one local JSON file, ~/.hermes/agentic-os/habits.json (override with HABITS_FILE).

What a habit can be
  build or quit      quit habits are kept under a limit (0 = stay off it completely)
  unit               check (yes/no), count with a goal, minutes with a goal (the page has a timer),
                     or a checklist of steps
  schedule           daily, certain weekdays, N times a week, N times a month, or every N days
  time of day        morning, afternoon, evening or anytime, plus an optional group and colour
  reminders          HH:MM times; the Dark Horse window raises a notification while a habit is open
  keystone           the one Hard Thing the brief always leads with
  golden rule        for quit habits: the cue, the reward you're after, and the routine to swap in

Every day of a habit is done, partial, missed, rest (an off day that holds the streak, capped per
week), off (not scheduled) or vacation (everything paused). Missed is explicit, so silence isn't the
only way a day can fail.

Voice CLI (names match loosely: "water", "read", "the hard thing")
  python habits.py add "Drink water" --count 8 --time morning --remind 09:00
  python habits.py add "Doomscrolling" --quit --minutes 30 --cue "bored in bed" --routine "read 5 pages"
  python habits.py add "Gym" --per-week 3 --group health
  python habits.py edit gym --days mon,wed,fri          change anything later (--name renames)
  python habits.py done water [--value 8] [--yesterday | --date D]
  python habits.py log water 2                           add 2 to today's count (or minutes)
  python habits.py step "morning routine" stretch        tick one checklist step
  python habits.py slip doomscrolling [15]               a slip on a quit habit
  python habits.py miss reading [--why "late meeting"]   mark it missed, with an optional reason
  python habits.py rest gym | undo gym                   off day / clear that day
  python habits.py archive|restore|delete gym
  python habits.py vacation 2026-12-20 2026-12-27 | vacation off
  python habits.py list | today | stats [habit] | awards | brief | evening | due
  python habits.py api < request.json                    JSON in, JSON out (the Console uses this)

Standard library only.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
from pathlib import Path

AOS = Path.home() / ".hermes" / "agentic-os"
FILE = Path(os.environ.get("HABITS_FILE") or AOS / "habits.json")
LEGACY = Path(os.environ.get("HARD_THING_FILE") or AOS / "hard-thing.json")

TIMES = ("morning", "afternoon", "evening", "anytime")
UNITS = ("check", "count", "minutes", "checklist")
SCHEDULES = ("daily", "weekdays", "per_week", "per_month", "every")
FLEXIBLE = ("per_week", "per_month")
WD = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
PALETTE = ("#4ade80", "#38bdf8", "#f472b6", "#facc15", "#a78bfa", "#fb923c", "#2dd4bf", "#f87171", "#94a3b8", "#c084fc")
MILESTONES = (3, 7, 14, 21, 30, 50, 66, 100, 150, 200, 365, 500, 1000)
TOTALS = (10, 50, 100, 250, 500, 1000)
HEAT_DAYS = 182


class HabitError(Exception):
    pass


# -- state ----------------------------------------------------------------------------------------

def empty() -> dict:
    return {"version": 1, "habits": [], "log": {}, "vacations": [], "awards": {}, "reminded": {},
            "settings": {"rest_per_week": 1}, "declined": False}


def load() -> dict:
    try:
        s = json.loads(FILE.read_text(encoding="utf-8"))
        if isinstance(s, dict):
            base = empty()
            base.update(s)
            base["settings"] = {**empty()["settings"], **(s.get("settings") or {})}
            return base
    except (OSError, ValueError):
        pass
    return migrate_legacy(empty())


def migrate_legacy(s: dict) -> dict:
    """Carry an old single Hard Thing (hard-thing.json) over as the keystone habit."""
    try:
        old = json.loads(LEGACY.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return s
    if old.get("thing"):
        h = make_habit(s, old["thing"], kind="quit" if old.get("kind") == "quit" else "build", keystone=True,
                       start=old.get("since"))
        h["archived"] = old.get("active") is False
        s["habits"].append(h)
        s["log"][h["id"]] = {d: ({"s": "done"} if st == "done" else {"s": st}) for d, st in (old.get("log") or {}).items()}
    s["declined"] = bool(old.get("declined"))
    return s


def save(s: dict) -> None:
    FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(s, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, FILE)


def iso(d: dt.date) -> str:
    return d.isoformat()


def date_of(v: str | None) -> dt.date | None:
    return dt.date.fromisoformat(v) if v else None


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:32] or "habit"


def make_habit(s: dict, name: str, kind: str = "build", keystone: bool = False, start: str | None = None, **kw) -> dict:
    base, n, ids = slug(name), 2, {h["id"] for h in s["habits"]}
    hid = base
    while hid in ids:
        hid, n = f"{base}-{n}", n + 1
    h = {"id": hid, "name": name.strip(), "kind": kind, "unit": "check", "goal": 1, "limit": 0, "steps": [],
         "schedule": {"type": "daily", "days": [], "n": 1}, "time": "anytime", "group": "",
         "color": PALETTE[len(s["habits"]) % len(PALETTE)], "reminders": [], "streaks": True,
         "keystone": keystone, "archived": False, "rule": {"cue": "", "reward": "", "routine": ""},
         "start": start or iso(dt.date.today()), "created": iso(dt.date.today()),
         "order": max([x.get("order", 0) for x in s["habits"]] + [0]) + 1}
    apply_fields(s, h, kw)
    return h


def apply_fields(s: dict, h: dict, f: dict) -> None:
    """Validated edits from the CLI or the page. Unknown or empty values are ignored."""
    if f.get("name"):
        h["name"] = str(f["name"]).strip()
    if f.get("kind") in ("build", "quit"):
        h["kind"] = f["kind"]
    if f.get("unit") in UNITS:
        h["unit"] = f["unit"]
    for k in ("goal", "limit"):
        if f.get(k) is not None and str(f[k]) != "":
            v = float(f[k])
            if v < 0:
                raise HabitError(f"{k} can't be negative")
            h[k] = int(v) if v == int(v) else v
    if f.get("steps") is not None:
        steps = f["steps"] if isinstance(f["steps"], list) else str(f["steps"]).split(",")
        h["steps"] = [str(x).strip() for x in steps if str(x).strip()]
        if h["steps"]:
            h["unit"] = "checklist"
    if h["unit"] == "checklist" and not h["steps"]:
        raise HabitError("a checklist habit needs steps")
    if h["unit"] == "check":
        h["goal"] = 1
    if h["kind"] == "build" and h["unit"] in ("count", "minutes") and not h.get("goal"):
        raise HabitError("a count or minutes habit needs a goal above zero")
    if f.get("schedule"):
        sc = dict(f["schedule"])
        t = sc.get("type", "daily")
        if t not in SCHEDULES:
            raise HabitError(f"schedule must be one of {', '.join(SCHEDULES)}")
        days = sorted({int(x) for x in sc.get("days") or [] if 0 <= int(x) <= 6})
        n = int(sc.get("n") or 1)
        if t == "weekdays" and not days:
            raise HabitError("pick at least one weekday")
        if n < 1 or (t == "per_week" and n > 7) or (t == "per_month" and n > 31):
            raise HabitError("that's not a possible number of times")
        h["schedule"] = {"type": t, "days": days, "n": n}
    if f.get("time") in TIMES:
        h["time"] = f["time"]
    if f.get("group") is not None:
        h["group"] = str(f["group"]).strip()[:40]
    if f.get("color") and re.fullmatch(r"#[0-9a-fA-F]{6}", str(f["color"])):
        h["color"] = f["color"]
    if f.get("reminders") is not None:
        rem = f["reminders"] if isinstance(f["reminders"], list) else str(f["reminders"]).split(",")
        out = []
        for r in rem:
            r = str(r).strip()
            if not r:
                continue
            m = re.fullmatch(r"(\d{1,2}):(\d{2})", r)
            if not m or int(m[1]) > 23 or int(m[2]) > 59:
                raise HabitError(f"reminder {r!r} isn't a time like 07:30")
            out.append(f"{int(m[1]):02d}:{m[2]}")
        h["reminders"] = sorted(set(out))
    if f.get("streaks") is not None:
        h["streaks"] = bool(f["streaks"])
    if f.get("rule"):
        h["rule"] = {k: str((f["rule"] or {}).get(k) or h["rule"].get(k) or "").strip()[:160] for k in ("cue", "reward", "routine")}
    if f.get("start"):
        date_of(f["start"])
        h["start"] = f["start"]
    if f.get("keystone") is not None:
        if f["keystone"]:
            for o in s["habits"]:
                o["keystone"] = False
        h["keystone"] = bool(f["keystone"])


def find(s: dict, q: str, include_archived: bool = True) -> dict:
    q = (q or "").strip().lower()
    pool = [h for h in s["habits"] if include_archived or not h["archived"]]
    if q in ("hard", "hard thing", "the hard thing", "keystone", "my hard thing", "the keystone"):
        for h in pool:
            if h["keystone"]:
                return h
        raise HabitError("No hard thing set yet.")
    for test in (lambda h: h["id"] == q, lambda h: h["name"].lower() == q,
                 lambda h: h["name"].lower().startswith(q), lambda h: q in h["name"].lower(),
                 lambda h: all(w in h["name"].lower() for w in q.split())):
        hits = [h for h in pool if test(h)]
        live = [h for h in hits if not h["archived"]] or hits
        if len(live) == 1:
            return live[0]
        if len(live) > 1:
            raise HabitError("Which one: " + ", ".join(h["name"] for h in live) + "?")
    raise HabitError(f"No habit called {q!r}.")


def active(s: dict) -> list[dict]:
    return sorted([h for h in s["habits"] if not h["archived"]], key=lambda h: (not h["keystone"], h.get("order", 0)))


# -- day math ----------------------------------------------------------------------------------

def on_vacation(s: dict, d: dt.date) -> bool:
    for v in s["vacations"]:
        if date_of(v["from"]) <= d and (not v.get("to") or d <= date_of(v["to"])):
            return True
    return False


def scheduled(h: dict, d: dt.date) -> bool:
    if d < date_of(h["start"]):
        return False
    sc = h["schedule"]
    t = sc["type"]
    if t == "weekdays":
        return d.weekday() in sc["days"]
    if t == "every":
        return (d - date_of(h["start"])).days % max(1, sc["n"]) == 0
    return True


def goal_of(h: dict) -> float:
    if h["unit"] == "checklist":
        return len(h["steps"]) or 1
    if h["unit"] == "check":
        return 1
    return h.get("goal") or 1


def entry(s: dict, h: dict, d: dt.date) -> dict | None:
    return (s["log"].get(h["id"]) or {}).get(iso(d))


def status(s: dict, h: dict, d: dt.date, today: dt.date) -> str:
    """done | partial | missed | rest | vacation | off | open (today, or a flexible habit) | unlogged | before"""
    if d < date_of(h["start"]):
        return "before"
    e = entry(s, h, d) or {}
    if e.get("s") in ("missed", "rest", "done"):
        return e["s"]
    v = e.get("v")
    if v is not None:
        if h["kind"] == "quit":
            return "done" if v <= h.get("limit", 0) else "missed"
        if v >= goal_of(h):
            return "done"
        if v > 0:
            return "partial"
    if on_vacation(s, d):
        return "vacation"
    if not scheduled(h, d):
        return "off"
    if d >= today or h["schedule"]["type"] in FLEXIBLE:
        return "open"
    return "unlogged"


HOLD = ("rest", "vacation", "off")


def run_ending(s: dict, h: dict, end: dt.date, today: dt.date) -> int:
    n, d, start = 0, end, date_of(h["start"])
    while d >= start:
        st = status(s, h, d, today)
        if st == "done":
            n += 1
        elif st not in HOLD:
            break
        d -= dt.timedelta(days=1)
    return n


def period_of(h: dict, d: dt.date) -> tuple[dt.date, dt.date]:
    if h["schedule"]["type"] == "per_month":
        first = d.replace(day=1)
        nxt = (first + dt.timedelta(days=32)).replace(day=1)
        return first, nxt - dt.timedelta(days=1)
    mon = d - dt.timedelta(days=d.weekday())
    return mon, mon + dt.timedelta(days=6)


def period_count(s: dict, h: dict, d: dt.date, today: dt.date) -> tuple[int, bool]:
    """(done days in the period containing d, whether the period is on vacation at all)."""
    a, b = period_of(h, d)
    n, vac, x = 0, False, a
    while x <= b:
        if status(s, h, x, today) == "done":
            n += 1
        vac = vac or on_vacation(s, x)
        x += dt.timedelta(days=1)
    return n, vac


def streak(s: dict, h: dict, today: dt.date) -> int:
    """Current run: days for fixed schedules, weeks or months for flexible ones."""
    if h["schedule"]["type"] in FLEXIBLE:
        need, n = h["schedule"]["n"], 0
        a, _ = period_of(h, today)
        got, _ = period_count(s, h, today, today)
        if got >= need:
            n += 1
        d = a - dt.timedelta(days=1)
        while d >= date_of(h["start"]):
            got, vac = period_count(s, h, d, today)
            if got >= need:
                n += 1
            elif not vac:
                break
            d = period_of(h, d)[0] - dt.timedelta(days=1)
        return n
    st = status(s, h, today, today)
    if st == "missed":
        return 0
    if st in ("done",) + HOLD:
        return run_ending(s, h, today, today)
    return run_ending(s, h, today - dt.timedelta(days=1), today)


def best(s: dict, h: dict, today: dt.date) -> int:
    start = date_of(h["start"])
    top = n = 0
    if h["schedule"]["type"] in FLEXIBLE:
        d = start
        while d <= today:
            a, b = period_of(h, d)
            got, vac = period_count(s, h, d, today)
            if got >= h["schedule"]["n"]:
                n += 1
            elif not vac and b < today:
                n = 0
            top = max(top, n)
            d = b + dt.timedelta(days=1)
        return top
    d = start
    while d <= today:
        st = status(s, h, d, today)
        if st == "done":
            n += 1
        elif st not in HOLD and not (d == today and st in ("open", "partial")):
            n = 0
        top = max(top, n)
        d += dt.timedelta(days=1)
    return top


def unit_word(h: dict, n: int) -> str:
    w = {"per_week": "week", "per_month": "month"}.get(h["schedule"]["type"], "day")
    return f"{n} {w}{'' if n == 1 else 's'}"


def rest_ok(s: dict, h: dict, d: dt.date) -> bool:
    cap = int(s["settings"].get("rest_per_week", 1))
    log = s["log"].get(h["id"]) or {}
    for a in range(7):
        start = d - dt.timedelta(days=6 - a)
        n = sum(1 for i in range(7) if (x := start + dt.timedelta(days=i)) != d and (log.get(iso(x)) or {}).get("s") == "rest")
        if n + 1 > cap:
            return False
    return True


# -- stats and awards ----------------------------------------------------------------------------

def stats(s: dict, h: dict, today: dt.date) -> dict:
    start = date_of(h["start"])
    flexible = h["schedule"]["type"] in FLEXIBLE
    total = good30 = bad30 = good = bad = 0
    values: list[float] = []
    by_wd = [[0, 0] for _ in range(7)]
    heat = []
    d = max(start, today - dt.timedelta(days=HEAT_DAYS - 1))
    hd = today - dt.timedelta(days=HEAT_DAYS - 1)
    while hd <= today:
        e = entry(s, h, hd) or {}
        heat.append({"d": iso(hd), "s": status(s, h, hd, today), "v": e.get("v")})
        hd += dt.timedelta(days=1)
    d = start
    while d <= today:
        st = status(s, h, d, today)
        e = entry(s, h, d) or {}
        if e.get("v") is not None:
            values.append(e["v"])
        if st == "done":
            total += 1
        if not flexible and d < today or (not flexible and st in ("done", "missed")):
            if st in ("done", "partial", "missed", "unlogged"):
                ok = st == "done"
                good, bad = good + ok, bad + (not ok)
                if (today - d).days < 30:
                    good30, bad30 = good30 + ok, bad30 + (not ok)
                if (today - d).days < 56:
                    by_wd[d.weekday()][0 if ok else 1] += 1
        d += dt.timedelta(days=1)
    if flexible:
        good = bad = good30 = bad30 = 0
        d = start
        while d <= today:
            a, b = period_of(h, d)
            got, vac = period_count(s, h, d, today)
            met = got >= h["schedule"]["n"]
            if a < start and not met:
                d = b + dt.timedelta(days=1)
                continue
            if b < today or met:
                if not (vac and not met):
                    good, bad = good + met, bad + (not met)
                    if (today - b).days < 30:
                        good30, bad30 = good30 + met, bad30 + (not met)
            d = b + dt.timedelta(days=1)
    rate = lambda g, b: round(100 * g / (g + b)) if g + b else None  # noqa: E731
    overall = rate(good, bad)
    weak = None
    if not flexible and overall is not None:
        cands = [(rate(*by_wd[i]), i) for i in range(7) if sum(by_wd[i]) >= 3]
        if cands:
            r, i = min(cands)
            if r is not None and r <= overall - 25:
                weak = {"day": WD[i], "rate": r}
    why = [{"d": k, "why": v["why"]} for k, v in sorted((s["log"].get(h["id"]) or {}).items(), reverse=True) if v.get("why")][:5]
    cur = streak(s, h, today)
    out = {"streak": cur, "best": max(best(s, h, today), cur), "unit": {"per_week": "weeks", "per_month": "months"}.get(h["schedule"]["type"], "days"),
           "total": total, "rate30": rate(good30, bad30), "rate": overall, "avg": round(sum(values) / len(values), 1) if values else None,
           "weak_day": weak, "whys": why, "heat": heat}
    if flexible:
        got, _ = period_count(s, h, today, today)
        out["period"] = {"done": got, "need": h["schedule"]["n"]}
    return out


def perfect(s: dict, d: dt.date, today: dt.date) -> bool:
    hs = [h for h in s["habits"] if not h["archived"] and h["schedule"]["type"] not in FLEXIBLE and scheduled(h, d)]
    if not hs or on_vacation(s, d):
        return False
    return all(status(s, h, d, today) in ("done", "rest") for h in hs)


def earned(s: dict, today: dt.date) -> dict[str, str]:
    """Every award the history supports, key -> spoken label."""
    out: dict[str, str] = {}
    any_done = False
    for h in s["habits"]:
        st = stats(s, h, today)
        unit = st["unit"][:-1]
        if st["total"]:
            any_done = True
        if h["streaks"]:
            for m in MILESTONES:
                if st["best"] >= m:
                    out[f"streak:{h['id']}:{m}"] = f"{m}-{unit} run on {h['name']}"
        for t in TOTALS:
            if st["total"] >= t:
                out[f"total:{h['id']}:{t}"] = f"{t} check-ins on {h['name']}"
        log = s["log"].get(h["id"]) or {}
        for k in sorted(log):
            d = date_of(k)
            if status(s, h, d, today) == "done" and status(s, h, d - dt.timedelta(days=1), today) == "missed":
                out[f"comeback:{h['id']}"] = f"never missed twice on {h['name']}"
                break
    if any_done:
        out["first"] = "first check-in"
    run = 0
    d = today - dt.timedelta(days=120)
    for _ in range(121):
        if perfect(s, d, today):
            run += 1
            out["perfect_day"] = "a perfect day"
            if run >= 7:
                out["perfect_week"] = "a perfect week"
        else:
            run = 0
        d += dt.timedelta(days=1)
    if len(active(s)) >= 5:
        out["five_habits"] = "five habits on the go"
    return out


def sync_awards(s: dict, today: dt.date) -> list[str]:
    """Record newly earned awards; returns their labels (said once, in the reply that earned them)."""
    now = earned(s, today)
    new = [label for k, label in now.items() if k not in s["awards"]]
    for k in now:
        s["awards"].setdefault(k, iso(today))
    return new


# -- what Celeste says ------------------------------------------------------------------------------

def say(name: str) -> str:
    t = name.rstrip(". ")
    if len(t) > 1 and t[0].isupper() and t[1].islower():
        t = t[0].lower() + t[1:]
    return t


def names(xs: list[str], cap: int = 2) -> str:
    if len(xs) > cap:
        return ", ".join(xs[:cap]) + f" and {len(xs) - cap} more"
    return " and ".join(xs) if len(xs) < 3 else ", ".join(xs[:-1]) + " and " + xs[-1]


def milestone_note(n: int, unit: str = "day") -> str:
    if n not in MILESTONES:
        return ""
    if n == 7 and unit == "day":
        return " That's a full week."
    if n == 30 and unit == "day":
        return " That's a month straight."
    if n == 365 and unit == "day":
        return " That's a year. Take a bow."
    return f" {n} is a milestone."


def progress(s: dict, h: dict, d: dt.date) -> str:
    v = (entry(s, h, d) or {}).get("v") or 0
    if h["unit"] == "minutes":
        return f"{v:g} of {goal_of(h):g} minutes"
    return f"{v:g} of {goal_of(h):g}"


def keystone_line(s: dict, h: dict, today: dt.date) -> str:
    yest = today - dt.timedelta(days=1)
    t, y = status(s, h, today, today), status(s, h, yest, today)
    cur, top = streak(s, h, today), best(s, h, today)
    quit_ = h["kind"] == "quit"
    target = f"staying off {say(h['name'])}" if quit_ else say(h["name"])
    ask = "Did you stay off it?" if quit_ else "Did you do it?"
    if t == "done":
        return f"Hard thing's already done today, {target}. Streak's at {cur} day{'s' if cur != 1 else ''}." + milestone_note(cur)
    if t == "rest":
        return f"Today's a rest day. Your {cur}-day streak holds."
    if t == "missed":
        return f"Today's marked missed. Best run is {top} day{'s' if top != 1 else ''}, and tomorrow is day one."
    if t == "vacation":
        return ""
    if y == "unlogged":
        log = dict(s["log"].get(h["id"]) or {})
        s2 = {**s, "log": {**s["log"], h["id"]: {**log, iso(yest): {"s": "done"}}}}
        if_done = run_ending(s2, h, yest, today)
        stake = "Say yes and day one is on the board." if if_done == 1 else f"Say yes and that's {if_done} days straight."
        return f"Yesterday's hard thing was {target}. {ask} {stake}"
    if cur:
        return f"Streak's at {cur} day{'s' if cur != 1 else ''}." + milestone_note(cur) + f" Today's hard thing is {target}; go make it {cur + 1}."
    if top:
        return f"Streak's reset, best run was {top} days. Today's hard thing is {target}. Make it day one."
    return f"Today's hard thing is {target}. Make it day one."


def week_recap(s: dict, today: dt.date) -> str:
    mon = today - dt.timedelta(days=today.weekday() + 7)
    rows = []
    for h in active(s):
        g = b = 0
        for i in range(7):
            d = mon + dt.timedelta(days=i)
            st = status(s, h, d, today)
            if h["schedule"]["type"] in FLEXIBLE:
                continue
            if st in ("done", "partial", "missed", "unlogged"):
                g, b = g + (st == "done"), b + (st != "done")
        if h["schedule"]["type"] in FLEXIBLE:
            got, vac = period_count(s, h, mon, today)
            if period_of(h, mon)[0] >= date_of(h["start"]) and (not vac or got):
                g, b = (1, 0) if got >= h["schedule"]["n"] else (0, 1)
        if g + b:
            rows.append((g / (g + b), h, g, b))
    if not rows:
        return ""
    pct = round(100 * sum(r[2] for r in rows) / sum(r[2] + r[3] for r in rows))
    line = f"Last week you hit {pct} percent of your habits"
    top = [r[1]["name"] for r in rows if r[0] == 1]
    low = min(rows, key=lambda r: r[0])
    if top and len(top) < len(rows):
        line += f"; {say(top[0])} was perfect"
    if low[0] < 0.6:
        line += f", and {say(low[1]['name'])} lagged"
    return line + "."


def brief(s: dict, today: dt.date | None = None) -> dict:
    """The habit part of the morning brief: the keystone first, then at most two more short sentences."""
    today = today or dt.date.today()
    hs = active(s)
    yest = today - dt.timedelta(days=1)
    if not hs:
        if s.get("declined"):
            return {"active": False, "line": "", "habits": 0}
        return {"active": False, "habits": 0,
                "line": "One more thing: you haven't picked a hard thing yet. Name one and I'll hold you to it every morning."}
    if on_vacation(s, today):
        until = next((v.get("to") for v in s["vacations"] if date_of(v["from"]) <= today and (not v.get("to") or today <= date_of(v["to"]))), None)
        when = f" through {date_of(until).strftime('%A %b %d').replace(' 0', ' ')}" if until else ""
        return {"active": True, "habits": len(hs), "vacation": True, "line": f"You're on vacation{when}, so every streak is frozen. Enjoy it."}
    parts: list[str] = []
    key = next((h for h in hs if h["keystone"]), None)
    if key:
        kl = keystone_line(s, key, today)
        if kl:
            parts.append(kl)
    rest = [h for h in hs if not h["keystone"]]
    open_y = [h["name"] for h in rest if status(s, h, yest, today) in ("unlogged", "partial") and scheduled(h, yest) and h["schedule"]["type"] not in FLEXIBLE]
    slipped = [h["name"] for h in rest if status(s, h, yest, today) == "missed" and scheduled(h, today)]
    extra: list[str] = []
    if open_y:
        extra.append(f"You didn't close {names([say(n) for n in open_y])} yesterday; tell me how {'it' if len(open_y) == 1 else 'they'} went.")
    if slipped:
        extra.append(f"Never miss twice: {names([say(n) for n in slipped])} slipped yesterday, so today counts.")
    if today.weekday() == 0 and len(extra) < 2:
        r = week_recap(s, today)
        if r:
            extra.append(r)
    if len(extra) < 2 and rest:
        due = [h for h in rest if scheduled(h, today) and status(s, h, today, today) not in ("done", "rest", "vacation", "off")
               and not (h["schedule"]["type"] in FLEXIBLE and period_count(s, h, today, today)[0] >= h["schedule"]["n"])]
        if due:
            line = f"{len(due)} habit{'s' if len(due) != 1 else ''} on today"
            runs = sorted(((streak(s, h, today), h) for h in due if h["streaks"]), key=lambda x: -x[0])
            close = next(((n, h) for n, h in runs if n + 1 in MILESTONES and h["schedule"]["type"] not in FLEXIBLE), None)
            if close:
                line += f"; do {say(close[1]['name'])} and you hit {close[0] + 1} days"
            elif runs and runs[0][0] >= 3:
                n, h = runs[0]
                line += f"; {say(h['name'])} is riding {unit_word(h, n)}"
            extra.append(line + ".")
        elif not open_y and not slipped:
            extra.append("Every habit's already closed today.")
    parts += extra[:2]
    return {"active": True, "habits": len(hs), "asks_yesterday": bool(open_y) or (key is not None and status(s, key, yest, today) == "unlogged"),
            "line": " ".join(parts)}


def evening(s: dict, today: dt.date | None = None) -> str:
    today = today or dt.date.today()
    if on_vacation(s, today):
        return "You're on vacation. Nothing to close tonight."
    left = []
    for h in active(s):
        st = status(s, h, today, today)
        if h["schedule"]["type"] in FLEXIBLE:
            got, _ = period_count(s, h, today, today)
            a, b = period_of(h, today)
            need = h["schedule"]["n"] - got
            if need > 0 and st != "done" and need >= (b - today).days + 1:
                left.append(f"{say(h['name'])} ({need} to go this {'week' if h['schedule']['type'] == 'per_week' else 'month'})")
            continue
        if not scheduled(h, today) or st in ("done", "rest", "missed"):
            continue
        if h["kind"] == "quit":
            left.append(f"{say(h['name'])}, if you stayed clean")
        elif st == "partial":
            left.append(f"{say(h['name'])} at {progress(s, h, today)}")
        else:
            left.append(say(h["name"]))
    if not left:
        return "Everything's closed today. Streaks are safe."
    return f"{len(left)} still open today: {names(left, cap=4)}. Close {'it' if len(left) == 1 else 'them'} before midnight."


# -- logging --------------------------------------------------------------------------------------

def log_set(state: dict, h: dict, d: dt.date, **e) -> dict:
    day = state["log"].setdefault(h["id"], {})
    cur = {k: v for k, v in (day.get(iso(d)) or {}).items()}
    cur.update(e)
    cur = {k: v for k, v in cur.items() if v not in (None, [], "")}
    if cur:
        day[iso(d)] = cur
    else:
        day.pop(iso(d), None)
    if d < date_of(h["start"]):
        h["start"] = iso(d)
    return cur


def act(s: dict, h: dict, op: str, d: dt.date, today: dt.date, value: float | None = None, why: str = "", step: str | int | None = None) -> str:
    if d > today:
        raise HabitError("Can't log the future.")
    when = "today" if d == today else "yesterday" if d == today - dt.timedelta(days=1) else d.strftime("%b %d").replace(" 0", " ")
    name = h["name"]
    e = entry(s, h, d) or {}
    if op == "undo":
        log_set(s, h, d, s=None, v=None, steps=None, why=None)
        return f"Cleared {say(name)} for {when}."
    if op == "rest":
        if e.get("s") != "rest" and not rest_ok(s, h, d):
            raise HabitError(f"{name} already had its rest day this week.")
        log_set(s, h, d, s="rest", v=None)
        n = streak(s, h, today)
        return f"Rest day for {say(name)} {when}." + (f" Streak holds at {unit_word(h, n)}." if n and h["streaks"] else "")
    if op == "miss":
        log_set(s, h, d, s="missed", why=why.strip()[:200] or None)
        tip = ""
        if h["kind"] == "quit" and h["rule"].get("routine"):
            tip = f" Next time {h['rule'].get('cue') or 'the urge hits'}, try {h['rule']['routine']} instead."
        return f"Marked {say(name)} missed {when}. Never miss twice; it's back on tomorrow." + tip
    if op == "step":
        if h["unit"] != "checklist":
            raise HabitError(f"{name} isn't a checklist.")
        idx = step if isinstance(step, int) else next((i for i, x in enumerate(h["steps"]) if str(step).lower() in x.lower()), None)
        if idx is None or not 0 <= idx < len(h["steps"]):
            raise HabitError(f"No step like {step!r} in {name}.")
        done = set(e.get("steps") or [])
        done ^= {idx}
        log_set(s, h, d, s=None, steps=sorted(done), v=len(done))
    elif op == "done":
        if h["kind"] == "quit":
            over = value is not None and value > h.get("limit", 0)
            log_set(s, h, d, s=None if over else "done", v=value)
        elif h["unit"] == "checklist":
            log_set(s, h, d, s=None, steps=list(range(len(h["steps"]))), v=len(h["steps"]))
        else:
            log_set(s, h, d, s=None, v=value if value is not None else goal_of(h))
    elif op in ("inc", "slip"):
        n = 1 if value is None else value
        v = (e.get("v") or 0) + n
        if v < 0:
            v = 0
        log_set(s, h, d, s=None, v=v)
    elif op == "set":
        log_set(s, h, d, s=None, v=value)
    else:
        raise HabitError(f"Unknown action {op}.")
    st = status(s, h, d, today)
    cur = streak(s, h, today)
    new = sync_awards(s, today)
    tail = (" Unlocked " + names(new, cap=3) + ".") if new else ""
    if st == "missed" and h["kind"] == "quit":
        tip = f" Next time {h['rule'].get('cue') or 'the urge hits'}, try {h['rule']['routine']}." if h["rule"].get("routine") else ""
        return f"That puts {say(name)} over the limit {when}. Logged it; tomorrow is clean.{tip}"
    if st == "partial":
        return f"{name}: {progress(s, h, d)} {when}." + tail
    if st == "done":
        streak_bit = f" Streak's at {unit_word(h, cur)}." + milestone_note(cur, unit_word(h, 1).split()[1]) if h["streaks"] and cur else ""
        if h["schedule"]["type"] in FLEXIBLE:
            got, _ = period_count(s, h, d, today)
            streak_bit = f" That's {got} of {h['schedule']['n']} this {'week' if h['schedule']['type'] == 'per_week' else 'month'}." + streak_bit
        if h["kind"] == "quit":
            v = (entry(s, h, d) or {}).get("v")
            if v:
                unit = " minutes" if h["unit"] == "minutes" else ""
                return f"{name} at {v:g} of {h.get('limit', 0):g}{unit} {when}; still under the limit." + streak_bit + tail
            return f"Clean on {say(name)} {when}." + streak_bit + tail
        amount = f", {progress(s, h, d)}" if h["unit"] in ("count", "minutes") else ""
        return f"Logged {say(name)} {when}{amount}." + streak_bit + tail
    if h["kind"] == "quit":
        return f"{name}: {progress(s, h, d)} {when}, limit {h.get('limit', 0):g}." + tail
    return f"Logged {say(name)} {when}." + tail


def set_vacation(s: dict, start: dt.date | None, end: dt.date | None, off: bool, today: dt.date) -> str:
    if off:
        for v in s["vacations"]:
            if date_of(v["from"]) <= today and (not v.get("to") or date_of(v["to"]) >= today):
                v["to"] = iso(today - dt.timedelta(days=1))
        s["vacations"] = [v for v in s["vacations"] if not v.get("to") or date_of(v["to"]) >= date_of(v["from"])]
        return "Welcome back. Streaks are live again from today."
    start = start or today
    if end and end < start:
        raise HabitError("The vacation ends before it starts.")
    s["vacations"].append({"from": iso(start), "to": iso(end) if end else None})
    return f"Vacation set from {start.strftime('%b %d').replace(' 0', ' ')}" + (f" to {end.strftime('%b %d').replace(' 0', ' ')}" if end else " until you say you're back") + ". Streaks are frozen."


def due(s: dict, now: dt.datetime, window_min: int = 20) -> list[dict]:
    """Reminders whose time passed in the last window_min minutes and whose habit is still open. Marks them sent."""
    today = now.date()
    out = []
    if on_vacation(s, today):
        return out
    for h in active(s):
        for r in h["reminders"]:
            hh, mm = map(int, r.split(":"))
            at = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
            key = f"{h['id']}@{r}"
            if not (at <= now <= at + dt.timedelta(minutes=window_min)) or s["reminded"].get(key) == iso(today):
                continue
            st = status(s, h, today, today)
            if st in ("done", "rest", "missed", "off"):
                continue
            s["reminded"][key] = iso(today)
            body = progress(s, h, today) if st == "partial" else "Still open today."
            if h["kind"] == "quit":
                body = h["rule"].get("routine") and f"If the urge hits, {h['rule']['routine']}." or "Stay clean today."
            n = streak(s, h, today)
            if n and h["streaks"]:
                body += f" {unit_word(h, n)} on the line."
            out.append({"id": h["id"], "name": h["name"], "time": r, "body": body})
    return out


# -- views ----------------------------------------------------------------------------------------

AWARD_LABELS = {"first": "first check-in", "perfect_day": "a perfect day", "perfect_week": "a perfect week",
                "five_habits": "five habits on the go"}


def award_label(s: dict, key: str, now: dict[str, str]) -> str:
    if key in now:
        return now[key]
    if key in AWARD_LABELS:
        return AWARD_LABELS[key]
    kind, hid, *n = key.split(":")
    h = next((x for x in s["habits"] if x["id"] == hid), None)
    nm = h["name"] if h else hid
    unit = {"per_week": "week", "per_month": "month"}.get(h["schedule"]["type"], "day") if h else "day"
    return {"streak": f"{n[0] if n else ''}-{unit} run on {nm}", "total": f"{n[0] if n else ''} check-ins on {nm}",
            "comeback": f"never missed twice on {nm}"}.get(kind, key)


def view(s: dict, today: dt.date | None = None) -> dict:
    today = today or dt.date.today()
    habits = []
    for h in sorted(s["habits"], key=lambda h: (h["archived"], not h["keystone"], h.get("order", 0))):
        st = stats(s, h, today)
        e = entry(s, h, today) or {}
        habits.append({**h, "today": {"status": status(s, h, today, today), "v": e.get("v"), "steps": e.get("steps") or [],
                                      "due": scheduled(h, today)}, "stats": st})
    earned_now = earned(s, today)
    awards = [{"key": k, "label": award_label(s, k, earned_now), "date": d} for k, d in sorted(s["awards"].items(), key=lambda x: x[1], reverse=True)]
    return {"date": iso(today), "habits": habits, "vacations": s["vacations"], "on_vacation": on_vacation(s, today),
            "awards": awards, "settings": s["settings"], "brief": brief(s, today)["line"], "evening": evening(s, today),
            "perfect_today": perfect(s, today, today)}


def api(req: dict, today: dt.date | None = None, now: dt.datetime | None = None) -> dict:
    today = today or dt.date.today()
    s = load()
    a = req.get("action") or "view"
    reply = ""
    try:
        if a == "view":
            return {"ok": True, **view(s, today)}
        if a == "due":
            out = due(s, now or dt.datetime.now())
            if out:
                save(s)
            return {"ok": True, "due": out}
        if a == "add":
            f = req.get("habit") or {}
            if not str(f.get("name") or "").strip():
                raise HabitError("Name the habit.")
            h = make_habit(s, f["name"], kind=f.get("kind", "build"), keystone=bool(f.get("keystone")),
                           **{k: v for k, v in f.items() if k not in ("name", "kind", "keystone")})
            if h["keystone"]:
                for o in s["habits"]:
                    o["keystone"] = False
            s["habits"].append(h)
            s["declined"] = False
            reply = f"Added {say(h['name'])}."
        elif a == "edit":
            h = find(s, req["id"])
            apply_fields(s, h, req.get("habit") or {})
            reply = f"Saved {say(h['name'])}."
        elif a in ("archive", "restore"):
            h = find(s, req["id"])
            h["archived"] = a == "archive"
            reply = f"{'Archived' if a == 'archive' else 'Restored'} {say(h['name'])}; history is kept."
        elif a == "delete":
            h = find(s, req["id"])
            s["habits"].remove(h)
            s["log"].pop(h["id"], None)
            s["awards"] = {k: v for k, v in s["awards"].items() if f":{h['id']}:" not in k and not k.endswith(f":{h['id']}")}
            reply = f"Deleted {say(h['name'])} and its history."
        elif a == "reorder":
            ids = req.get("ids") or []
            for i, hid in enumerate(ids):
                for h in s["habits"]:
                    if h["id"] == hid:
                        h["order"] = i + 1
            reply = "Reordered."
        elif a == "log":
            h = find(s, req["id"])
            d = date_of(req.get("date")) or today
            reply = act(s, h, req.get("op", "done"), d, today, req.get("value"), req.get("why") or "", req.get("step"))
        elif a == "vacation":
            reply = set_vacation(s, date_of(req.get("from")), date_of(req.get("to")), bool(req.get("off")), today)
        elif a == "settings":
            cap = int((req.get("settings") or {}).get("rest_per_week", s["settings"]["rest_per_week"]))
            if not 0 <= cap <= 7:
                raise HabitError("Rest days per week must be 0 to 7.")
            s["settings"]["rest_per_week"] = cap
            reply = f"Rest days capped at {cap} a week."
        else:
            raise HabitError(f"Unknown action {a}.")
    except HabitError as e:
        return {"ok": False, "error": str(e), **view(s, today)}
    except (KeyError, ValueError, TypeError) as e:
        return {"ok": False, "error": f"Bad request: {e}", **view(s, today)}
    new = sync_awards(s, today)
    if new and "Unlocked" not in reply:
        reply += " Unlocked " + names(new, cap=3) + "."
    save(s)
    return {"ok": True, "reply": reply, **view(s, today)}


# -- cli ------------------------------------------------------------------------------------------

def parse_days(v: str) -> list[int]:
    out = []
    for x in re.split(r"[,\s]+", v.lower()):
        if x[:3] in WD:
            out.append(WD.index(x[:3]))
        elif x == "weekdays":
            out += [0, 1, 2, 3, 4]
        elif x == "weekends":
            out += [5, 6]
        elif x:
            raise HabitError(f"{x!r} isn't a weekday")
    return out


def fields_from(a: argparse.Namespace) -> dict:
    f: dict = {}
    if getattr(a, "rename", None):
        f["name"] = a.rename
    if a.quit:
        f["kind"] = "quit"
    if a.build:
        f["kind"] = "build"
    if a.count is not None:
        f.update(unit="count", goal=a.count)
    if a.minutes is not None:
        f.update(unit="minutes", goal=a.minutes)
    if a.check:
        f["unit"] = "check"
    if a.steps:
        f["steps"] = a.steps
    if a.limit is not None:
        f["limit"] = a.limit
    if a.quit and a.minutes is not None and a.limit is None:
        f["limit"] = a.minutes
    if a.quit and a.count is not None and a.limit is None:
        f["limit"] = a.count
    if a.days:
        f["schedule"] = {"type": "weekdays", "days": parse_days(a.days)}
    elif a.per_week:
        f["schedule"] = {"type": "per_week", "n": a.per_week}
    elif a.per_month:
        f["schedule"] = {"type": "per_month", "n": a.per_month}
    elif a.every:
        f["schedule"] = {"type": "every", "n": a.every}
    elif a.daily:
        f["schedule"] = {"type": "daily"}
    for k in ("time", "group", "color"):
        if getattr(a, k):
            f[k] = getattr(a, k)
    if a.remind is not None:
        f["reminders"] = a.remind
    if a.keystone:
        f["keystone"] = True
    if a.no_streak:
        f["streaks"] = False
    if any((a.cue, a.reward, a.routine)):
        f["rule"] = {"cue": a.cue, "reward": a.reward, "routine": a.routine}
    return f


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    def habit_opts(p: argparse.ArgumentParser) -> None:
        p.add_argument("--quit", action="store_true", help="something to stay off or keep under a limit")
        p.add_argument("--build", action="store_true")
        p.add_argument("--check", action="store_true", help="plain yes/no")
        p.add_argument("--count", type=float, help="a count goal (quit: the limit)")
        p.add_argument("--minutes", type=float, help="a minutes goal (quit: the limit)")
        p.add_argument("--steps", help="comma-separated checklist steps")
        p.add_argument("--limit", type=float)
        p.add_argument("--daily", action="store_true")
        p.add_argument("--days", help="mon,wed,fri | weekdays | weekends")
        p.add_argument("--per-week", type=int)
        p.add_argument("--per-month", type=int)
        p.add_argument("--every", type=int, help="every N days")
        p.add_argument("--time", choices=TIMES)
        p.add_argument("--group")
        p.add_argument("--color")
        p.add_argument("--remind", help="comma-separated HH:MM times ('' clears)")
        p.add_argument("--keystone", action="store_true", help="make it the hard thing")
        p.add_argument("--no-streak", action="store_true")
        p.add_argument("--cue")
        p.add_argument("--reward")
        p.add_argument("--routine")

    p = sub.add_parser("add")
    p.add_argument("name", nargs="+")
    habit_opts(p)
    p = sub.add_parser("edit")
    p.add_argument("habit")
    p.add_argument("--name", dest="rename")
    habit_opts(p)

    def when(p: argparse.ArgumentParser) -> None:
        g = p.add_mutually_exclusive_group()
        g.add_argument("--yesterday", action="store_true")
        g.add_argument("--date")

    for name in ("done", "rest", "undo", "miss"):
        p = sub.add_parser(name)
        p.add_argument("habit", nargs="+")
        p.add_argument("--value", type=float)
        p.add_argument("--why", default="")
        when(p)
    for name in ("log", "slip"):
        p = sub.add_parser(name)
        p.add_argument("habit")
        p.add_argument("amount", nargs="?", type=float)
        when(p)
    p = sub.add_parser("step")
    p.add_argument("habit")
    p.add_argument("step")
    when(p)
    for name in ("archive", "restore", "delete"):
        p = sub.add_parser(name)
        p.add_argument("habit", nargs="+")
    p = sub.add_parser("vacation")
    p.add_argument("start", nargs="?")
    p.add_argument("end", nargs="?")
    p = sub.add_parser("stats")
    p.add_argument("habit", nargs="*")
    for name in ("list", "today", "awards", "brief", "evening", "due", "api", "json"):
        sub.add_parser(name)
    a = ap.parse_args(argv)

    today = dt.date.today()
    if a.cmd == "api":
        req = json.loads(sys.stdin.read() or "{}")
        print(json.dumps(api(req, today), ensure_ascii=False))
        return 0
    s = load()
    try:
        if a.cmd == "add":
            f = fields_from(a)
            h = make_habit(s, " ".join(a.name), **f)
            if h["keystone"]:
                for o in s["habits"]:
                    o["keystone"] = False
            s["habits"].append(h)
            s["declined"] = False
            print(f"Added {say(h['name'])}.")
        elif a.cmd == "edit":
            h = find(s, a.habit)
            apply_fields(s, h, fields_from(a))
            print(f"Saved {say(h['name'])}.")
        elif a.cmd in ("done", "rest", "undo", "miss", "log", "slip", "step"):
            q = " ".join(a.habit) if isinstance(a.habit, list) else a.habit
            h = find(s, q, include_archived=False)
            d = date_of(a.date) if a.date else today - dt.timedelta(days=1) if a.yesterday else today
            op = {"log": "inc"}.get(a.cmd, a.cmd)
            value = getattr(a, "value", None) if a.cmd in ("done", "rest", "undo", "miss") else getattr(a, "amount", None)
            print(act(s, h, op, d, today, value, getattr(a, "why", ""), getattr(a, "step", None)))
        elif a.cmd in ("archive", "restore", "delete"):
            r = api({"action": a.cmd, "id": " ".join(a.habit)}, today)
            if not r["ok"]:
                raise HabitError(r["error"])
            print(r["reply"])
            return 0
        elif a.cmd == "vacation":
            off = (a.start or "").lower() in ("off", "over", "done", "back")
            print(set_vacation(s, None if off else date_of(a.start), date_of(a.end), off, today))
        elif a.cmd == "brief":
            print(brief(s, today)["line"] or "No habits yet.")
            return 0
        elif a.cmd == "evening":
            print(evening(s, today))
            return 0
        elif a.cmd == "due":
            out = due(s, dt.datetime.now())
            save(s)
            print(json.dumps(out, ensure_ascii=False))
            return 0
        elif a.cmd == "json":
            print(json.dumps(view(s, today), ensure_ascii=False))
            return 0
        elif a.cmd in ("list", "today"):
            hs = active(s)
            if not hs:
                print("No habits yet.")
            for h in hs:
                if a.cmd == "today" and not scheduled(h, today):
                    continue
                st = stats(s, h, today)
                star = "*" if h["keystone"] else " "
                print(f"{star} {h['name']:<28} {status(s, h, today, today):<9} streak {st['streak']} {st['unit']:<6} best {st['best']:<4} {h['time']}")
            return 0
        elif a.cmd == "stats":
            hs = [find(s, " ".join(a.habit))] if a.habit else active(s)
            for h in hs:
                st = stats(s, h, today)
                weak = f", weakest on {st['weak_day']['day']} ({st['weak_day']['rate']}%)" if st["weak_day"] else ""
                print(f"{h['name']}: streak {st['streak']} {st['unit']}, best {st['best']}, {st['total']} check-ins, "
                      f"30-day {st['rate30'] if st['rate30'] is not None else '-'}%, all-time {st['rate'] if st['rate'] is not None else '-'}%{weak}")
            return 0
        elif a.cmd == "awards":
            sync_awards(s, today)
            save(s)
            e = earned(s, today)
            if not s["awards"]:
                print("No awards yet. The first one comes with your first check-in.")
            for k, d in sorted(s["awards"].items(), key=lambda x: x[1]):
                print(f"{d}  {award_label(s, k, e)}")
            return 0
    except HabitError as e:
        print(str(e), file=sys.stderr)
        return 1
    sync_awards(s, today) if a.cmd in ("add", "edit") else None
    save(s)
    return 0


if __name__ == "__main__":
    sys.exit(main())
