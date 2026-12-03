"""
Agentic OS Updater: updates Celeste (Hermes) Steam-style.

A small window of its own closes Agentic OS (Console, Hermes, tray app), saves a
safety copy, runs `hermes update` while showing a progress bar with a percentage
and time left, then reopens Agentic OS and checks Celeste answers. If anything
fails, the previous version is put back before Agentic OS reopens.

Started by the tray app (Settings > Update Celeste, or the tray menu):
    pythonw scripts/updater.py --port 18443 --job <id>

Nothing else runs while it works: Agentic OS refuses to start while the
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
import tkinter as tk
from pathlib import Path
from tkinter import ttk

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import agentic_os as aos  # noqa: E402
from agentic_os import (  # noqa: E402
    APP_DIR, DETACHED, ICON, JOB_FILE, LOG_DIR, UPDATE_HOLD, UPDATER_MUTEX, App, explain_update_failure,
    find_app_window, focus_window, git_in, log, sc, send_remote, setup_logging, tray_class, user32,
)

TITLE = "Agentic OS Updater"
HISTORY = APP_DIR / "updater-history.json"
WM_CLOSE = 0x0010

# The update's phases, in order: (key, what the window says, output that starts it, usual seconds).
# Usual seconds double as weights for the percentage; past runs replace them (updater-history.json).
PHASES: list[tuple[str, str, str | None, float]] = [
    ("close", "Closing Agentic OS", None, 12),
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
    ("start", "Starting Celeste and Agentic OS", None, 60),
]
INSTALL_FROM = "fetch"  # from here on the update can't be cancelled safely
GIT_PCT = re.compile(r"(?:Updating files|Receiving objects|Resolving deltas|Checking out files):\s+(\d{1,3})%")


class Progress:
    """Turns phase changes and elapsed time into a steady percentage and a time-left estimate."""

    def __init__(self) -> None:
        try:
            hist = json.loads(HISTORY.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            hist = {}
        self.expected = {k: float(hist.get(k, d)) for k, _, _, d in PHASES}
        self.order = [k for k, *_ in PHASES]
        self.idx = 0
        self.started: dict[str, float] = {"close": time.time()}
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
        for k, _, pat, _ in PHASES:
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
        return PHASES[self.idx][1]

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
            pct = min(99.0, 100 * (done + cur * frac) / total)
            self.shown = max(self.shown, pct)
            after = sum(self.expected[k] for k in self.order[self.idx + 1:])
            left = max(cur - el, cur * 0.1) + after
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
            HISTORY.write_text(json.dumps(hist, indent=1), encoding="utf-8")
        except OSError:
            pass


class Cancelled(Exception):
    pass


class Updater(App):
    """The update itself, reusing the tray app's Hermes helpers, reporting to the window."""

    def __init__(self, port: int, jid: str, ui: "queue.Queue[tuple]") -> None:
        super().__init__(port, gateway=True, background=True)
        self.ui = ui
        self.progress = Progress()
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
        if self.cancel_requested.is_set() and self.can_cancel:
            raise Cancelled()
        self.progress.enter(key)
        if self.progress.order.index(key) >= self.progress.order.index(INSTALL_FROM):
            self.can_cancel = False
            self.ui.put(("cancellable", False))
        self.step(dict((k, n) for k, n, *_ in PHASES)[key])

    # -- closing and reopening Agentic OS
    def close_os(self) -> None:
        if send_remote(self.port, "quit_all"):
            deadline = time.time() + 30
            while time.time() < deadline and user32.FindWindowW(tray_class(self.port), None):
                time.sleep(0.5)
        hwnd = find_app_window()
        if hwnd:
            user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
        sc.free_port("console", self.port)

    def reopen_os(self, release) -> bool:
        """Start Agentic OS the normal way (window and all) and wait for Celeste and the Console to answer."""
        release()  # Agentic OS won't start while the updater's mutex is held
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

    def whats_new(self, old_head: str, ha: Path) -> list[str]:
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

    # -- the update
    def run(self, release) -> None:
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
                self.step("Closing Agentic OS again to put the previous version back")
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
        self.step("Starting Celeste and Agentic OS on the previous version")
        if self.reopen_os(release):
            self.finish("rolled_back", f"The update didn't work, so Celeste is back on {old_version}. {why}",
                        "Nothing was lost. Try again later; details are in hermes-update.log." + note)
            self.ui.put(("done", "rolled_back", old_version, why, []))
        else:
            self.finish("failed", f"The update didn't work and Celeste won't start on {old_version} either. {why}",
                        f"Your data is safe in {snap}. Run `hermes update` in a terminal to see the full error.")
            self.ui.put(("done", "failed", why, str(snap), []))


class Demo(Updater):
    """`--demo`: walks the window through a pretend update. Touches nothing (for checking the window)."""

    def job_save(self) -> None:
        self.ui.put(("detail", self.job.get("detail") or ""))

    def run(self, release) -> None:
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
        self.title = tk.Label(f, text="Updating Celeste…", font=("Segoe UI Semibold", 13), fg=FG, bg=BG, anchor="w")
        self.title.pack(fill="x")
        self.sub = tk.Label(f, text="Agentic OS closes while this runs and reopens on its own when it's done.",
                            font=("Segoe UI", 9), fg=DIM, bg=BG, anchor="w")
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
            self.phase.configure(text="Cancelling. Agentic OS will reopen.")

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
                    self.sub.configure(text=f"From {ev[1]}. Agentic OS closes while this runs and reopens on its own.")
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
        if state == "done":
            self.bar.configure(style="Ok.Horizontal.TProgressbar")
            self.bar["value"] = 100
            self.pct.configure(text="100%")
            if a == b and not notes:
                self.title.configure(text="Celeste is up to date")
                self.sub.configure(text=f"Already on the newest version ({b}). Agentic OS is open again.")
            else:
                self.title.configure(text="Celeste is updated")
                self.sub.configure(text=f"{a} → {b}. Celeste is answering and Agentic OS is open again.")
            self.phase.configure(text="Done")
            if notes:
                self.notes.configure(text="What's new:\n" + "\n".join(f"•  {n}" for n in notes))
            self.countdown = 15 if notes else 6
            self.right.configure(text=f"Close ({self.countdown})", command=self.root.destroy)
            self.root.after(1000, self.count_down)
        else:
            self.bar.configure(style="Warn.Horizontal.TProgressbar")
            titles = {"cancelled": "Update cancelled", "rolled_back": "Update didn't finish",
                      "failed": "Update failed"}
            self.title.configure(text=titles.get(state, "Update stopped"))
            if state == "cancelled":
                self.sub.configure(text="Nothing changed. Agentic OS is open again.")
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


def main(argv: list[str]) -> int:
    port = int(argv[argv.index("--port") + 1]) if "--port" in argv else 18443
    jid = argv[argv.index("--job") + 1] if "--job" in argv else f"updater-{int(time.time())}"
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

    # Belt and braces: if anything starts Agentic OS anyway, its watchdog leaves Hermes alone.
    if "--demo" not in argv:
        UPDATE_HOLD.write_text(json.dumps({"until": time.time() + 2 * 3600, "pid": os.getpid(),
                                           "why": "Celeste is updating"}), encoding="utf-8")
    log.info("==== updater starting (port %s, job %s)", port, jid)
    ui: queue.Queue[tuple] = queue.Queue()
    u = (Demo if "--demo" in argv else Updater)(port, jid, ui)
    root = tk.Tk()
    Window(root, u, ui)
    worker = threading.Thread(target=u.run, args=(release,), daemon=True)
    worker.start()
    root.mainloop()
    # Window closed early (only possible once finished or while minimised): let the work finish.
    worker.join()
    release()
    UPDATE_HOLD.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
