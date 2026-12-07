"""
Dark Horse Updater: updates Celeste (Hermes) Steam-style.

A small window of its own closes Dark Horse (Console, Hermes, tray app), saves a
safety copy, runs `hermes update` while showing a progress bar with a percentage
and time left, then reopens Dark Horse and checks Celeste answers. If anything
fails, the previous version is put back before Dark Horse reopens.

Started by the tray app (Settings > Update Celeste, or the tray menu):
    pythonw scripts/updater.py --port 18443 --job <id>

Nothing else runs while it works: Dark Horse refuses to start while the
updater's mutex is held and shows this window instead.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import json
import math
import os
import queue
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import tkinter as tk
from pathlib import Path
from tkinter import ttk

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import agentic_os as aos  # noqa: E402
from agentic_os import (  # noqa: E402
    APP_DIR, DETACHED, ICON, JOB_FILE, LOG_DIR, UPDATE_HOLD, UPDATER_MUTEX, App, explain_update_failure,
    find_app_window, focus_window, get_json, git_in, log, profile_env, sc, send_remote, setup_logging, tray_class,
    user32,
)
from hermes_versions import BuildFailed, Builder, Versions, remove_tree  # noqa: E402

TITLE = "Dark Horse Updater"
HISTORY = APP_DIR / "updater-history.json"
WM_CLOSE = 0x0010

# The update's phases, in order: (key, what the window says, output that starts it, usual seconds).
# Usual seconds double as weights for the percentage; past runs replace them (updater-history.json).
PHASES: list[tuple[str, str, str | None, float]] = [
    ("close", "Closing Dark Horse", None, 12),
    ("backup", "Saving a safety copy", None, 25),
    ("fetch", "Checking for the new version", r"Updating Hermes Agent|Fetching updates|Update channel", 45),
    ("pull", "Downloading the new version", r"Pulling updates|new commit", 240),
    ("restore", "Keeping your own changes", r"Restoring local changes", 15),
    ("deps", "Installing components", r"Preparing Node dependencies|Handing off", 240),
    ("tui", "Building the terminal app", r"Building the TUI|TUI is up to date", 90),
    ("web", "Building the web app", r"Building the web UI|Web UI is up to date", 150),
    ("desktop", "Building the desktop app", r"Building desktop|Packaging the desktop|Desktop app is up to date", 420),
    ("skills", "Updating skills", r"Syncing bundled skills", 30),
    ("config", "Updating settings", r"Checking configuration", 20),
    ("tools", "Finishing the install", r"Update complete|Already up to date|Installing chromium|Installing cua-driver", 90),
    ("start", "Starting Celeste and Dark Horse", None, 60),
]
INSTALL_FROM = "fetch"  # from here on the update can't be cancelled safely

# Side by side (the default): the new version is built in its own folder while Celeste keeps running.
SIDE_PHASES: list[tuple[str, str, str | None, float]] = [
    ("check", "Checking for the new version", None, 20),
    ("copy", "Making a new folder for the new version", None, 25),
    ("code", "Getting the new version", None, 90),
    ("python", "Installing components", r"Resolved \d+ packages|Prepared \d+ packages", 240),
    ("build", "Building the web and terminal apps", r"Building the TUI|Building the web UI", 300),
    ("prepare", "Setting up the new version and asking the model a test question", None, 480),
    ("test", "Testing the new version", None, 60),
    ("switch", "Switching Celeste over", None, 30),
    ("verify", "Checking Celeste answers a real question", None, 90),
]
ROLLBACK_PHASES: list[tuple[str, str, str | None, float]] = [
    ("check", "Finding the previous version", None, 5),
    ("prepare", "Getting the previous version ready", None, 300),
    ("switch", "Switching Celeste back", None, 30),
    ("verify", "Checking Celeste answers a real question", None, 90),
]
GIT_PCT = re.compile(r"(?:Updating files|Receiving objects|Resolving deltas|Checking out files):\s+(\d{1,3})%")


class Progress:
    """Turns phase changes and elapsed time into a steady percentage and a time-left estimate."""

    def __init__(self, phases: list[tuple[str, str, str | None, float]] = PHASES, mode: str = "inplace") -> None:
        self.phases, self.mode = phases, mode
        try:
            hist = json.loads(HISTORY.read_text(encoding="utf-8")).get(mode) or {}
        except (OSError, ValueError, AttributeError):
            hist = {}
        self.expected = {k: float(hist.get(k, d)) for k, _, _, d in phases}
        self.order = [k for k, *_ in phases]
        self.idx = 0
        self.started: dict[str, float] = {self.order[0]: time.time()}
        self.ended: dict[str, float] = {}
        self.explicit: float | None = None
        self.shown = 0.0
        self.t0 = time.time()
        self.lock = threading.Lock()

    def enter(self, key: str) -> None:
        with self.lock:
            i = self.order.index(key)
            if i <= self.idx and key != self.order[0]:
                return
            now = time.time()
            for k in self.order[self.idx:i]:
                self.ended.setdefault(k, now)
            self.idx, self.explicit = i, None
            self.started[key] = now

    def line(self, text: str) -> None:
        for k, _, pat, _ in self.phases:
            if pat and re.search(pat, text, re.I) and self.order.index(k) > self.idx:
                self.enter(k)
        m = GIT_PCT.search(text)
        if m:
            with self.lock:
                self.explicit = min(0.99, int(m.group(1)) / 100)

    @property
    def key(self) -> str:
        return self.order[self.idx]

    @property
    def label(self) -> str:
        return self.phases[self.idx][1]

    def snapshot(self) -> tuple[float, float | None]:
        """(percent 0..100, seconds left or None while it's too early to tell)."""
        with self.lock:
            now = time.time()
            total = sum(self.expected.values())
            done = sum(self.expected[k] for k in self.order[:self.idx])
            cur = self.expected[self.key]
            el = now - self.started.get(self.key, now)
            if self.explicit is not None:
                frac = self.explicit
            elif el <= 0.8 * cur:
                frac = el / cur
            else:  # running long: keep creeping toward the end of the phase, never past it
                frac = 0.8 + 0.18 * (1 - math.exp(-(el - 0.8 * cur) / (0.5 * cur)))
            # A phase running far past its usual time still moves the bar a little (time spent is
            # work done), so it never sits frozen; the time left grows with it instead of lying.
            over = max(0.0, el - cur)
            pct = min(99.0, 100 * (done + cur * frac + 0.5 * over) / (total + over))
            self.shown = max(self.shown, pct)
            after = sum(self.expected[k] for k in self.order[self.idx + 1:])
            left = max(cur - el, cur * 0.15, 20 if el > cur else 0) + after
            return self.shown, (left if now - self.t0 > 6 else None)

    def save(self) -> None:
        """Remember how long each phase really took, so the next estimate is closer."""
        now = time.time()
        hist = dict(self.expected)
        for k in self.order:
            if k in self.started:
                took = self.ended.get(k, now) - self.started[k]
                if took > 1:
                    hist[k] = round(0.5 * hist[k] + 0.5 * took, 1)
        try:
            allh = json.loads(HISTORY.read_text(encoding="utf-8"))
            if not isinstance(allh.get(self.mode, None), dict):
                allh = {}
        except (OSError, ValueError, AttributeError):
            allh = {}
        allh[self.mode] = hist
        try:
            HISTORY.write_text(json.dumps(allh, indent=1), encoding="utf-8")
        except OSError:
            pass


class Cancelled(Exception):
    pass


class Updater(App):
    """The update itself, reusing the tray app's Hermes helpers, reporting to the window."""

    def __init__(self, port: int, jid: str, ui: "queue.Queue[tuple]", mode: str = "side", auto: bool = False) -> None:
        super().__init__(port, gateway=True, background=True)
        self.ui = ui
        self.mode, self.auto = mode, auto
        phases = {"side": SIDE_PHASES, "rollback": ROLLBACK_PHASES}.get(mode, PHASES)
        self.install_from = {"side": "switch", "rollback": "switch"}.get(mode, INSTALL_FROM)
        self.progress = Progress(phases, mode)
        self.cancel_requested = threading.Event()
        self.can_cancel = True
        self.job_active = True
        self.job = {"id": jid, "action": "update", "state": "running", "started": time.time(), "steps": [],
                    "message": "", "fix": None, "detail": "", "log": str(LOG_DIR / "hermes-update.log"),
                    "via": "updater"}

    # -- the tray app's hooks, pointed at the window
    def toast(self, *a, **k) -> None:
        pass

    def set_status(self, message: str, **kv) -> None:
        if message:
            log.info("updater: %s", message)

    def refresh_tray(self) -> None:
        pass

    def job_save(self) -> None:
        super().job_save()
        self.ui.put(("detail", self.job.get("detail") or ""))

    def on_output(self, line: str) -> None:
        self.progress.line(line)
        self.ui.put(("log", line))

    def phase(self, key: str) -> None:
        self.cancelled()
        self.progress.enter(key)
        if self.progress.order.index(key) >= self.progress.order.index(self.install_from):
            self.can_cancel = False
            self.ui.put(("cancellable", False))
        self.step(dict((k, n) for k, n, *_ in self.progress.phases)[key])

    # -- for hermes_versions.Builder
    def cancelled(self) -> None:
        if self.cancel_requested.is_set() and self.can_cancel:
            raise Cancelled()

    def detail(self, text: str) -> None:
        self.job["detail"] = text
        self.job_save()

    # -- closing and reopening Dark Horse
    def close_os(self) -> None:
        if send_remote(self.port, "quit_all"):
            deadline = time.time() + 30
            while time.time() < deadline and user32.FindWindowW(tray_class(self.port), None):
                time.sleep(0.5)
        hwnd = find_app_window(include_hidden=True, port=self.port)
        if hwnd:
            user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
        sc.free_port("console", self.port)

    def reopen_os(self, release) -> bool:
        """Start Dark Horse the normal way (window and all) and wait for Celeste and the Console to answer."""
        release()  # Dark Horse won't start while the updater's mutex is held
        exe = Path(sys.executable)
        pyw = exe.with_name("pythonw.exe") if exe.with_name("pythonw.exe").exists() else exe
        subprocess.Popen([str(pyw), str(HERE / "agentic_os.py"), "--port", str(self.port)], cwd=str(HERE),
                         creationflags=DETACHED, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
        deadline = time.time() + 240
        while time.time() < deadline:
            if self.gateway_up() and self.console_healthy():
                return True
            if "keeps failing" in (self.load_state().get("message") or ""):
                break
            time.sleep(2)
        return self.gateway_up()

    def whats_new(self, old_head: str, ha: Path) -> list[str]:  # noqa: C901
        try:
            new_head = git_in(ha, "rev-parse", "HEAD").strip()
            if not old_head or new_head == old_head:
                return []
            subjects = git_in(ha, "log", "--no-merges", "--format=%s", "-n", "400", f"{old_head}..{new_head}")
        except Exception:
            return []
        picks: list[str] = []
        for s in subjects.splitlines():
            m = re.match(r"(feat|fix)(\([^)]*\))?!?:\s*(.+)", s)
            if m and len(picks) < 6:
                text = m.group(3).strip()
                picks.append(("New: " if m.group(1) == "feat" else "Fixed: ") + text[:1].upper() + text[1:90])
        return picks

    # -- side by side (default)
    def run(self, release) -> None:
        if self.mode == "inplace":
            self.run_in_place(release)
        else:
            self.run_side(release)

    def hold(self, on: bool, why: str = "Celeste is switching versions") -> None:
        if on:
            UPDATE_HOLD.write_text(json.dumps({"until": time.time() + 30 * 60, "pid": os.getpid(), "why": why}),
                                   encoding="utf-8")
        else:
            UPDATE_HOLD.unlink(missing_ok=True)

    def run_side(self, release) -> None:
        v = Versions()
        b = Builder(self, v)
        old_version = "unknown"
        try:
            self.phase("check")
            old_version = self.hermes_version()
            self.job["from_version"] = old_version
            self.ui.put(("from", old_version))
            if self.mode == "rollback":
                prev = Path(v.state().get("previous") or "")
                if not prev.name or not prev.is_dir() or prev.resolve() == v.current().resolve():
                    raise BuildFailed("There's no previous version to go back to yet. One is kept after each update.")
                # A folder that hasn't run from where it sits now (the original, after its move) sets up
                # its components first: do that while Celeste keeps running, and only switch if a real
                # model call answers from it.
                self.phase("prepare")
                if not (prev / ".agentic-os-prepared").exists():
                    self.detail("Getting the previous version ready while Celeste keeps running")
                    problem = b.prepare(prev)
                    if problem:
                        raise BuildFailed(f"The previous version couldn't start ({problem}). Nothing was changed.")
                self.switch(v, prev, release, old_version, going_back=True)
                return
            self.detail("Asking Hermes about new releases")
            chk = self.check_hermes_update()
            plan = b.plan(chk.get("release_sha"))
            plan["release_version"] = chk.get("latest") if chk.get("release_sha") else None
            self.job.update(latest=chk.get("latest"), kept=plan["branches"])
            if not plan["release"] and not plan["missing"]:
                self.progress.save()
                self.finish("done", f"Celeste is already up to date ({old_version}). Nothing to install.")
                self.ui.put(("done", "done", old_version, old_version, []))
                return
            found = b.reusable(plan)
            if found:
                dest, tested = found
                self.detail(f"Using the new version already built in {dest.name}")
                for k in ("copy", "code", "python", "build") + (("prepare", "test") if tested else ()):
                    self.phase(k)
                if not tested:
                    b.finish(dest, b.v.built(dest) or {})
            else:
                dest = b.build(plan)
            b.building = None
            self.switch(v, dest, release, old_version, notes_from=plan["head"])
        except Cancelled:
            self.drop_partial(b)
            self.finish("rolled_back", "Update cancelled. Nothing changed; Celeste kept running.", None)
            self.ui.put(("done", "cancelled", "", "", []))
        except BuildFailed as e:
            self.drop_partial(b)
            self.finish("rolled_back", f"Celeste is still on {old_version}. {e}",
                        "Nothing changed. Details are in hermes-update.log.")
            self.ui.put(("done", "unchanged", old_version, str(e), []))
        except Exception as e:
            log.exception("updater failed")
            self.drop_partial(b)
            self.finish("failed", f"The update stopped: {e}", "Details are in hermes-update.log and app.log.")
            self.ui.put(("done", "failed", str(e), "", []))
        finally:
            self.hold(False)
            if not self.gateway_up():  # whatever happened, don't leave Celeste down
                self.bring_up_hermes()

    def drop_partial(self, b: Builder) -> None:
        # A finished build that failed a later step stays, so Update again skips straight to the tests.
        if (b.building and b.building.exists() and not (b.building / ".agentic-os-ready").exists()
                and not (b.building / ".agentic-os-built").exists()):
            remove_tree(b.building)

    def kill_users_of(self, folder: Path) -> None:
        """Processes still running out of the Hermes folder (helpers the gateway left behind)."""
        for pid in self.procs_matching(str(folder)):
            for p in sc.child_tree(pid):
                sc.terminate(p)

    def api_answers(self) -> bool:
        key = profile_env(self.profile, "API_SERVER_KEY")
        for _ in range(10):
            h = get_json(self.gw_url + "/v1/models", timeout=10,
                         headers={"Authorization": f"Bearer {key}"} if key else None)
            if h and "data" in h:
                return True
            time.sleep(3)
        return False

    def model_answers(self) -> str | None:
        """One real, tiny chat through the gateway, the same road the Console's Chat takes.
        Returns the problem, or None when the model answered."""
        key = profile_env(self.profile, "API_SERVER_KEY")
        body = json.dumps({"model": "hermes-agent", "stream": False,
                           "messages": [{"role": "user", "content": "Reply with just the word: pong"}]}).encode()
        problem = "no answer"
        for attempt in range(2):
            req = urllib.request.Request(self.gw_url + "/v1/chat/completions", data=body, method="POST",
                                         headers={"Content-Type": "application/json",
                                                  **({"Authorization": f"Bearer {key}"} if key else {})})
            try:
                with urllib.request.urlopen(req, timeout=240) as r:
                    data = json.loads(r.read().decode("utf-8", "replace"))
                text = (data.get("choices") or [{}])[0].get("message", {}).get("content") or ""
                if "pong" in text.lower():
                    return None
                problem = f"unexpected answer: {text[:80]!r}"
            except urllib.error.HTTPError as e:
                problem = f"HTTP {e.code}: {e.read(300).decode('utf-8', 'replace')}"
            except (OSError, ValueError) as e:
                problem = str(e)[:160]
            log.info("model check try %d: %s", attempt + 1, problem)
            time.sleep(5)
        return problem

    def verify(self, console_was_up: bool) -> list[str]:
        fails = []
        if not self.wait_gateway(60):
            fails.append("Celeste's gateway didn't answer")
        elif not self.api_answers():
            fails.append("Celeste's API didn't answer")
        else:
            self.detail("Asking Celeste one tiny question to be sure the model answers")
            problem = self.model_answers()
            if problem:
                fails.append(f"the model didn't answer through Celeste ({problem})")
        if self.hermes_version() == "unknown":
            fails.append("`hermes --version` failed")
        if console_was_up and not self.console_healthy():
            deadline = time.time() + 60
            while time.time() < deadline and not self.console_healthy():
                time.sleep(2)
            if not self.console_healthy():
                fails.append("the Console didn't answer")
        return fails

    def switch(self, v: Versions, dest: Path, release, old_version: str, going_back: bool = False,
               notes_from: str = "") -> None:
        """Point hermes-agent at dest, check Celeste answers, and point it straight back if she doesn't."""
        self.phase("switch")
        first = not v.is_junction()
        prev = v.current()
        console_was_up = self.console_healthy()
        self.hold(True)
        if first:
            # The very first time, today's folder moves into versions/ (Windows only allows that with
            # nothing running from it), so Dark Horse closes for this one switch.
            self.detail("First switch: Dark Horse closes for a moment while the current version moves aside")
            self.ui.put(("closing",))
            self.close_os()
            self.stop_hermes(for_update=True)
            self.kill_users_of(v.live)
            v.dir.mkdir(exist_ok=True)
            orig = v.dir / f"{time.strftime('%Y%m%d-%H%M', time.localtime(prev.stat().st_mtime))}-original"
            moved = False
            for attempt in range(20):
                try:
                    os.rename(v.live, orig)
                    moved = True
                    break
                except OSError as e:
                    log.info("moving %s aside: %s (try %d)", v.live, e, attempt + 1)
                    self.detail(f"Waiting for Windows to let go of the folder (try {attempt + 1} of 20)")
                    if attempt in (5, 12):
                        self.kill_users_of(v.live)
                    time.sleep(3)
            if not moved:
                self.hold(False)
                self.reopen_os(release)
                raise BuildFailed("Windows kept a file in the current version busy, so it couldn't be moved "
                                  "aside. Restart the computer and press Update again: the new version is "
                                  "already built, so it takes about a minute.")
            prev = orig
            v.point_to(prev)  # the junction exists from here on, pointing at what ran before
        else:
            self.detail("Pausing Celeste for the switch")
            self.stop_hermes(for_update=True)
        v.point_to(dest)
        v.save(current=str(dest), previous=str(prev), switched=time.time(), failed=None)
        log.info("hermes-agent -> %s (previous %s)", dest, prev)

        self.phase("verify")
        if first:
            up = self.reopen_os(release)
        else:
            up = self.bring_up_hermes(ignore_hold=True)
        fails = self.verify(console_was_up or first) if up else ["Celeste didn't start"]
        if not fails:
            self.hold(False)
            new_version = self.hermes_version()
            info = v.ready(dest) or {}
            notes = [] if going_back else self.whats_new(notes_from, dest)
            if info.get("replayed") and not going_back:
                notes = notes[:5] + ["Kept: your own changes (" + ", ".join(info["replayed"]) + ")"]
            self.job.update(to_version=new_version, whats_new=notes, folder=dest.name)
            self.progress.save()
            try:
                v.prune(keep=2, log=log.info)
            except OSError as e:
                log.warning("couldn't remove an old version: %s", e)
            if going_back:
                self.finish("done", f"Celeste is back on the previous version ({new_version}) and answering.")
            else:
                self.finish("done", f"Celeste updated to {new_version} and is answering. "
                            "The previous version is kept: Go back switches to it in seconds.")
            self.ui.put(("done", "back" if going_back else "done", old_version, new_version, notes))
            return

        why = "; ".join(fails)
        log.warning("new version failed its live checks (%s); switching back", why)
        self.ui.put(("rollback",))
        self.step("Switching back to the version that worked")
        self.stop_hermes(for_update=True)
        v.point_to(prev)
        v.save(current=str(prev), previous=str(dest), failed=str(dest))
        ok = self.bring_up_hermes(ignore_hold=True) and not self.verify(False)
        self.hold(False)
        if ok:
            self.finish("rolled_back", f"The new version didn't pass its checks ({why}), so Celeste is back "
                        f"on {old_version}.", "Nothing was lost. Details are in hermes-update.log.")
            self.ui.put(("done", "rolled_back", old_version, why, []))
        else:
            self.finish("failed", f"Celeste won't start on either version ({why}).",
                        f"Run `hermes doctor` in a terminal. Both versions are in {v.dir}.")
            self.ui.put(("done", "failed", why, "", []))

    # -- in place (the old way, kept as a fallback: updater.py --in-place)
    def run_in_place(self, release) -> None:
        self.hold(True, "Celeste is updating")
        ha = self.hermes_home() / "hermes-agent"
        try:
            self.phase("close")
            self.close_os()

            self.phase("backup")
            old_version = self.hermes_version()
            self.job["from_version"] = old_version
            self.ui.put(("from", old_version))
            try:
                old_head = git_in(ha, "rev-parse", "HEAD").strip()
                patch = git_in(ha, "diff", "--binary", "HEAD")
                old_untracked = set(git_in(ha, "ls-files", "--others", "--exclude-standard").splitlines())
            except Exception:
                old_head, patch, old_untracked = "", "", set()
            backup = self.hermes_home() / "backups" / f"agentic-os-pre-update-{time.strftime('%Y%m%d-%H%M%S')}"
            backup.mkdir(parents=True, exist_ok=True)
            (backup / "old-head.txt").write_text(old_head, encoding="utf-8")
            (backup / "local-changes.patch").write_text(patch, encoding="utf-8")
            if not self.stop_hermes(for_update=True):
                raise RuntimeError(f"Couldn't stop Celeste cleanly (port {self.gw_port} stays open). "
                                   "Restart the computer, then try again.")
            snap = self.snapshot()
            self.job["backup"] = str(snap)

            self.phase("fetch")
            code, out = self.run_logged([str(self.hermes_exe()), "update", "--yes", "--no-backup",
                                         "--no-gateway-restart"], 60 * 60)
            # On Windows the update hands off to the venv Python for its last part: wait for that too.
            waited = time.time()
            while self.hermes_updating() and time.time() - waited < 30 * 60:
                time.sleep(3)
            why = explain_update_failure(out, code)
            ok = code == 0
            if ok:
                rc, _ = self.run_logged([str(self.hermes_exe()), "--version"], 120)
                if rc != 0:
                    ok, why = False, "The new version installed but won't run."
            if ok:
                sc.free_port("gateway", self.gw_port)  # the update may have started its own gateway
                self.phase("start")
                if self.reopen_os(release):
                    new_version = self.hermes_version()
                    notes = self.whats_new(old_head, ha)
                    self.job.update(to_version=new_version, whats_new=notes)
                    self.progress.save()
                    same = new_version == old_version and not notes
                    self.finish("done", "Celeste was already up to date." if same
                                else f"Celeste updated to {new_version} and is answering.")
                    self.ui.put(("done", "done", old_version, new_version, notes))
                    return
                why = f"The update installed, but Celeste wouldn't start on it. {self.gateway_failure_reason()}"
                self.ui.put(("cancellable", False))
                self.step("Closing Dark Horse again to put the previous version back")
                self.close_os()

            self.rollback(ha, old_head, patch, old_untracked, backup, old_version, why, snap, release)
        except Cancelled:
            self.finish("rolled_back", "Update cancelled before anything changed.", None)
            self.reopen_os(release)
            self.ui.put(("done", "cancelled", "", "", []))
        except Exception as e:
            log.exception("updater failed")
            self.finish("failed", f"The update stopped: {e}", "Details are in hermes-update.log and app.log.")
            try:
                self.reopen_os(release)
            finally:
                self.ui.put(("done", "failed", str(e), "", []))
        finally:
            UPDATE_HOLD.unlink(missing_ok=True)

    def rollback(self, ha, old_head, patch, old_untracked, backup, old_version, why, snap, release) -> None:
        self.step("Putting the previous version back")
        self.ui.put(("rollback",))
        self.stop_hermes(for_update=True)
        note = ""
        if old_head:
            (ha / ".git" / "index.lock").unlink(missing_ok=True)
            self.run_logged(["git", "reset", "--hard", old_head], 900, cwd=ha)
            self.remove_new_untracked(ha, old_untracked)
            if patch.strip():
                pf = str(backup / "local-changes.patch")
                rc, _ = self.run_logged(["git", "apply", "--whitespace=nowarn", pf], 120, cwd=ha)
                if rc != 0:
                    rc, _ = self.run_logged(["git", "apply", "--3way", "--whitespace=nowarn", pf], 120, cwd=ha)
                if rc != 0:
                    self.run_logged(["git", "reset", "--hard", old_head], 900, cwd=ha)
                    note = f" Your own edits to Hermes are saved in {pf}."
        self.step("Starting Celeste and Dark Horse on the previous version")
        if self.reopen_os(release):
            self.finish("rolled_back", f"The update didn't work, so Celeste is back on {old_version}. {why}",
                        "Nothing was lost. Try again later; details are in hermes-update.log." + note)
            self.ui.put(("done", "rolled_back", old_version, why, []))
        else:
            self.finish("failed", f"The update didn't work and Celeste won't start on {old_version} either. {why}",
                        f"Your data is safe in {snap}. Run `hermes update` in a terminal to see the full error.")
            self.ui.put(("done", "failed", why, str(snap), []))


class Demo(Updater):
    """`--demo`: walks the window through a pretend update. Touches nothing (for checking the window).
    --demo alone shows the side-by-side update; add --rollback or --in-place for the others."""

    def job_save(self) -> None:
        self.ui.put(("detail", self.job.get("detail") or ""))

    def hold(self, on: bool, why: str = "") -> None:
        pass

    def run(self, release) -> None:
        if self.mode == "rollback":
            self.phase("check"); self.ui.put(("from", "v0.24.0")); time.sleep(1)
            self.phase("switch"); time.sleep(1.5)
            self.phase("verify"); time.sleep(2)
            return self.ui.put(("done", "back", "v0.24.0", "v0.23.6", []))
        if self.mode != "side":
            return self.run_demo_in_place()
        self.phase("check"); self.ui.put(("from", "v0.23.6")); time.sleep(1.5)
        self.phase("copy"); self.detail("Cloning into versions/20261203-0300"); time.sleep(1.5)
        self.phase("code")
        for p in range(0, 101, 5):
            self.on_output(f"Receiving objects: {p}% ({p * 120}/12000)")
            time.sleep(0.08)
        self.detail("Putting your own changes back (local/hands-free)"); time.sleep(1)
        self.phase("python"); self.on_output("Resolved 212 packages in 3.1s"); time.sleep(2)
        self.on_output("Prepared 54 packages in 1m 06s"); time.sleep(1)
        self.phase("build"); self.on_output("  -> Building the TUI..."); time.sleep(1.5)
        self.on_output("  -> Building the web UI..."); time.sleep(1.5)
        self.phase("test"); time.sleep(1.5)
        self.phase("switch"); self.detail("Pausing Celeste for the switch"); time.sleep(1.5)
        self.phase("verify"); time.sleep(2)
        state = os.environ.get("AOS_DEMO_END", "done")
        if state == "rolled_back":
            self.ui.put(("rollback",)); time.sleep(2)
            self.ui.put(("done", "rolled_back", "v0.23.6", "Celeste's API didn't answer", []))
        elif state == "unchanged":
            self.ui.put(("done", "unchanged", "v0.23.6", "Your own Hermes changes on local/hands-free don't fit "
                         "the new version, so nothing was changed. They need merging by hand once.", []))
        else:
            self.ui.put(("done", "done", "v0.23.6", "v0.24.0",
                         ["New: Voice replies stream as they're written", "Fixed: Gateway restarts cleanly on Windows",
                          "Kept: your own changes (local/hands-free)"]))

    def run_demo_in_place(self) -> None:
        self.phase("close"); time.sleep(1.5)
        self.phase("backup"); self.ui.put(("from", "v0.23.6")); time.sleep(2)
        self.phase("fetch")
        for line, pause in [("☤ Updating Hermes Agent...", 1), ("→ Fetching updates...", 2),
                            ("→ Found 812 new commit(s)", 0.5), ("→ Pulling updates...", 1),
                            *[(f"Updating files: {p}% ({p * 25}/2500)", 0.15) for p in range(0, 101, 4)],
                            ("  → Preparing Node dependencies…", 3), ("  → Building the TUI…", 2),
                            ("  → Building the web UI…", 2), ("→ Building desktop packaged app…", 3),
                            ("→ Syncing bundled skills...", 1), ("→ Checking configuration for new options...", 1),
                            ("✓ Update complete! (v0.23.6 → v0.24.0)", 1)]:
            self.on_output(line)
            time.sleep(pause)
        self.phase("start"); time.sleep(3)
        state = os.environ.get("AOS_DEMO_END", "done")
        if state == "rolled_back":
            self.ui.put(("rollback",)); time.sleep(2)
            self.ui.put(("done", "rolled_back", "v0.23.6", "Hermes couldn't download the update (no internet?).", []))
        else:
            self.ui.put(("done", "done", "v0.23.6", "v0.24.0",
                         ["New: Voice replies stream as they're written", "Fixed: Gateway restarts cleanly on Windows",
                          "New: Faster skill search"]))


# --------------------------------------------------------------------------- window

BG, PANEL, FG, DIM, ACCENT, OK, WARN, BAD = "#15131f", "#1e1b2e", "#f4f2ff", "#a7a3bf", "#8b5cf6", "#34d399", "#fbbf24", "#f87171"


class Window:
    SUBTITLE = {
        "side": "Celeste keeps working while the new version gets ready. She pauses for under a minute at the end.",
        "rollback": "Switching Celeste back to the version she ran before. Under a minute.",
        "inplace": "Dark Horse closes while this runs and reopens on its own when it's done.",
    }

    def __init__(self, root: tk.Tk, updater: Updater, ui: "queue.Queue[tuple]") -> None:
        self.root, self.u, self.ui = root, updater, ui
        self.finished = False
        self.countdown = 0
        root.title(TITLE)
        root.configure(bg=BG)
        root.resizable(False, False)
        try:
            if ICON.exists():
                root.iconbitmap(default=str(ICON))
        except tk.TclError:
            pass
        st = ttk.Style(root)
        st.theme_use("clam")
        st.configure("A.Horizontal.TProgressbar", troughcolor=PANEL, background=ACCENT, bordercolor=PANEL,
                     lightcolor=ACCENT, darkcolor=ACCENT, thickness=10)
        st.configure("Ok.Horizontal.TProgressbar", troughcolor=PANEL, background=OK, bordercolor=PANEL,
                     lightcolor=OK, darkcolor=OK, thickness=10)
        st.configure("Warn.Horizontal.TProgressbar", troughcolor=PANEL, background=WARN, bordercolor=PANEL,
                     lightcolor=WARN, darkcolor=WARN, thickness=10)

        f = tk.Frame(root, bg=BG, padx=22, pady=18)
        f.pack(fill="both", expand=True)
        self.title = tk.Label(f, text="Going back to the previous version…" if updater.mode == "rollback"
                              else "Updating Celeste…", font=("Segoe UI Semibold", 13), fg=FG, bg=BG, anchor="w")
        self.title.pack(fill="x")
        self.sub = tk.Label(f, text=self.SUBTITLE.get(updater.mode, self.SUBTITLE["inplace"]),
                            font=("Segoe UI", 9), fg=DIM, bg=BG, anchor="w", justify="left", wraplength=440)
        self.sub.pack(fill="x", pady=(2, 12))
        self.bar = ttk.Progressbar(f, style="A.Horizontal.TProgressbar", mode="determinate", maximum=100, length=440)
        self.bar.pack(fill="x")
        row = tk.Frame(f, bg=BG)
        row.pack(fill="x", pady=(8, 0))
        self.phase = tk.Label(row, text="Getting ready", font=("Segoe UI", 10), fg=FG, bg=BG, anchor="w")
        self.phase.pack(side="left")
        self.pct = tk.Label(row, text="0%", font=("Segoe UI Semibold", 10), fg=FG, bg=BG, anchor="e")
        self.pct.pack(side="right")
        self.detail = tk.Label(f, text="", font=("Consolas", 8), fg=DIM, bg=BG, anchor="w", width=70)
        self.detail.pack(fill="x", pady=(4, 0))
        self.notes = tk.Label(f, text="", font=("Segoe UI", 9), fg=FG, bg=BG, anchor="w", justify="left",
                              wraplength=440)
        self.notes.pack(fill="x")

        btns = tk.Frame(f, bg=BG)
        btns.pack(fill="x", pady=(14, 0))
        self.more = self._button(btns, "Show details", self.toggle_log)
        self.more.pack(side="left")
        self.right = self._button(btns, "Cancel", self.on_cancel)
        self.right.pack(side="right")
        self.second: tk.Button | None = None

        self.logbox = tk.Text(f, height=12, bg=PANEL, fg=DIM, font=("Consolas", 8), relief="flat", wrap="none",
                              insertbackground=FG)
        self.log_shown = False

        root.protocol("WM_DELETE_WINDOW", self.on_close)
        root.update_idletasks()
        w, h = root.winfo_reqwidth(), root.winfo_reqheight()
        root.geometry(f"+{(root.winfo_screenwidth() - w) // 2}+{(root.winfo_screenheight() - h) // 3}")
        root.attributes("-topmost", True)
        root.after(1500, lambda: root.attributes("-topmost", False))
        root.after(100, self.pump)
        root.after(250, self.tick)

    def _button(self, parent, text, cmd, primary=False) -> tk.Button:
        return tk.Button(parent, text=text, command=cmd, font=("Segoe UI", 9), relief="flat", bd=0, padx=14, pady=5,
                         bg=ACCENT if primary else PANEL, fg="#ffffff" if primary else FG,
                         activebackground="#7c4ddb" if primary else "#2a2640", activeforeground="#ffffff",
                         cursor="hand2")

    def toggle_log(self) -> None:
        self.log_shown = not self.log_shown
        if self.log_shown:
            self.logbox.pack(fill="both", expand=True, pady=(12, 0))
            self.more.configure(text="Hide details")
        else:
            self.logbox.pack_forget()
            self.more.configure(text="Show details")

    def on_cancel(self) -> None:
        if self.finished:
            self.root.destroy()
        elif self.u.can_cancel:
            self.u.cancel_requested.set()
            self.right.configure(text="Cancelling…", state="disabled")
            self.phase.configure(text="Cancelling. Dark Horse will reopen.")

    def on_close(self) -> None:
        if self.finished:
            self.root.destroy()
        elif self.u.can_cancel:
            self.on_cancel()
        else:
            self.root.iconify()  # installing: it can't stop safely; keep going out of the way

    def tick(self) -> None:
        if not self.finished:
            pct, left = self.u.progress.snapshot()
            self.bar["value"] = pct
            eta = ""
            if left is not None:
                eta = "less than a minute left" if left < 60 else f"about {math.ceil(left / 60)} min left"
            self.pct.configure(text=f"{int(pct)}%" + (f"  ·  {eta}" if eta else ""))
            self.phase.configure(text=self.u.progress.label + "…")
            self.root.title(f"{int(pct)}% · {TITLE}")
            self.root.after(250, self.tick)

    def count_down(self) -> None:
        if self.countdown <= 0:
            return
        self.countdown -= 1
        if self.countdown == 0:
            self.root.destroy()
            return
        self.right.configure(text=f"Close ({self.countdown})")
        self.root.after(1000, self.count_down)

    def pump(self) -> None:
        try:
            while True:
                ev = self.ui.get_nowait()
                kind = ev[0]
                if kind == "detail" and ev[1]:
                    self.detail.configure(text=ev[1][:90])
                elif kind == "log":
                    self.logbox.insert("end", ev[1] + "\n")
                    self.logbox.see("end")
                    self.detail.configure(text=ev[1][:90])
                elif kind == "from":
                    self.sub.configure(text=f"From {ev[1]}. " + self.SUBTITLE.get(self.u.mode, ""))
                elif kind == "closing":
                    self.sub.configure(text="First switch: Dark Horse closes for a moment and reopens on its own.")
                elif kind == "cancellable":
                    if not ev[1]:
                        self.right.configure(text="Can't cancel now", state="disabled")
                elif kind == "rollback":
                    self.bar.configure(style="Warn.Horizontal.TProgressbar")
                    self.title.configure(text="Putting the previous version back…")
                elif kind == "done":
                    self.done(*ev[1:])
        except queue.Empty:
            pass
        if self.root.winfo_exists():
            self.root.after(100, self.pump)

    def done(self, state: str, a: str, b: str, notes: list[str]) -> None:
        self.finished = True
        self.root.title(TITLE)
        self.detail.configure(text="")
        self.right.configure(state="normal")
        if state == "back":
            self.bar.configure(style="Ok.Horizontal.TProgressbar")
            self.bar["value"] = 100
            self.pct.configure(text="100%")
            self.title.configure(text="Celeste is on the previous version")
            self.sub.configure(text=f"{a} → {b}. She's answering. Update installs the newer one again any time.")
            self.phase.configure(text="Done")
            self.countdown = 8
            self.right.configure(text=f"Close ({self.countdown})", command=self.root.destroy)
            self.root.after(1000, self.count_down)
        elif state == "done":
            self.bar.configure(style="Ok.Horizontal.TProgressbar")
            self.bar["value"] = 100
            self.pct.configure(text="100%")
            if a == b and not notes:
                self.title.configure(text="Celeste is up to date")
                self.sub.configure(text=f"Already on the newest version ({b}). Nothing to install.")
            else:
                self.title.configure(text="Celeste is updated")
                self.sub.configure(text=f"{a} → {b}. Celeste is answering. The previous version is kept: "
                                        "Settings > Update Celeste > Go back switches to it in seconds."
                                   if self.u.mode == "side" else
                                   f"{a} → {b}. Celeste is answering and Dark Horse is open again.")
            self.phase.configure(text="Done")
            if notes:
                self.notes.configure(text="What's new:\n" + "\n".join(f"•  {n}" for n in notes))
            self.countdown = 15 if notes else 6
            self.right.configure(text=f"Close ({self.countdown})", command=self.root.destroy)
            self.root.after(1000, self.count_down)
        else:
            self.bar.configure(style="Warn.Horizontal.TProgressbar")
            titles = {"cancelled": "Update cancelled", "rolled_back": "Update didn't finish",
                      "failed": "Update failed", "unchanged": "Update didn't finish"}
            self.title.configure(text=titles.get(state, "Update stopped"))
            if state == "cancelled":
                self.sub.configure(text="Nothing changed. Celeste kept running the whole time."
                                   if self.u.mode != "inplace" else "Nothing changed. Dark Horse is open again.")
            elif state == "unchanged":
                self.sub.configure(text=f"Celeste is still on {a} and kept running. Nothing changed.")
                self.notes.configure(text=b)
            elif state == "rolled_back":
                self.sub.configure(text=f"Celeste is back on {a}, exactly as before. Nothing was lost.")
                self.notes.configure(text=b)
            else:
                self.sub.configure(text="Your data is safe. The details below show what went wrong.")
                self.notes.configure(text=a)
            self.phase.configure(text="")
            self.pct.configure(text="")
            self.right.configure(text="Close", command=self.root.destroy)
            if state != "cancelled":
                self.second = self._button(self.right.master, "Open logs", lambda: os.startfile(LOG_DIR))
                self.second.pack(side="right", padx=(0, 8))
                if not self.log_shown:
                    self.toggle_log()
            if state != "failed":
                # Celeste is running; don't let a forgotten window block the next update.
                self.countdown = 300
                self.right.configure(text=f"Close ({self.countdown})")
                self.root.after(1000, self.count_down)


def main(argv: list[str]) -> int:
    port = int(argv[argv.index("--port") + 1]) if "--port" in argv else 18443
    jid = argv[argv.index("--job") + 1] if "--job" in argv else f"updater-{int(time.time())}"
    mode = "rollback" if "--rollback" in argv else "inplace" if "--in-place" in argv else "side"
    auto = "--auto" in argv  # started by the overnight install
    setup_logging()
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        pass

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateMutexW.argtypes = [wt.LPVOID, wt.BOOL, wt.LPCWSTR]
    k32.CreateMutexW.restype = wt.HANDLE
    mutex = k32.CreateMutexW(None, False, UPDATER_MUTEX)
    if ctypes.get_last_error() == 183:  # already updating: show that window
        hwnd = user32.FindWindowW(None, TITLE)
        if hwnd:
            focus_window(hwnd)
        return 0
    released = threading.Event()

    def release() -> None:
        UPDATE_HOLD.unlink(missing_ok=True)  # or the reopened app would leave Hermes stopped
        if not released.is_set():
            released.set()
            k32.CloseHandle(mutex)

    log.info("==== updater starting (port %s, job %s, %s%s)", port, jid, mode, ", overnight" if auto else "")
    ui: queue.Queue[tuple] = queue.Queue()
    u = (Demo if "--demo" in argv else Updater)(port, jid, ui, mode=mode, auto=auto)
    root = tk.Tk()
    Window(root, u, ui)
    worker = threading.Thread(target=u.run, args=(release,), daemon=True)
    worker.start()
    root.mainloop()
    # Window closed early (only possible once finished or while minimised): let the work finish.
    worker.join()
    release()
    if "--demo" not in argv:
        UPDATE_HOLD.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
