#!/usr/bin/env python3
"""Dark Horse desktop app for Windows: launcher, supervisor and tray icon. Standard library only.

  pythonw agentic_os.py               open the app: start what's missing, open the window, stay in the tray
  python  agentic_os.py --background  same, without opening a window (used by Start with Windows)
  python  agentic_os.py status        what's running, which build, where the logs are
  python  agentic_os.py rebuild       build the current code and swap it in (asks the running app)
  python  agentic_os.py restart       restart the Console (asks the running app; starts one if none)
  python  agentic_os.py stop [--all]  stop the app and the Console (--all: Hermes too)

  --port N        Console port (default: config.json `port`, else 18443)
  --no-gateway    leave Hermes alone (don't start or watch it)

What it fixes:
  * One instance. Clicking the icon again focuses the open window instead of stacking servers.
  * Never a stale build. The Console is built into one of two slots (.next-app-a / .next-app-b),
    stamped with a fingerprint of the source. The served slot is never rebuilt in place (that is
    what broke CSS before); a new build goes into the other slot and is swapped in when Hermes is
    idle, with automatic rollback if it doesn't come up with its styles.
  * Health checks every 10 s. A Console or Hermes that stops answering is restarted, with backoff,
    and the tray says so. A model that fails (expired sign-in, rejected key, no credits) shows as a
    warning icon and a notification with the fix.
  * A splash window opens at once, shows what is happening (building, starting, what failed), and
    turns into the Console when it's ready.

Logs: ~/.hermes/agentic-os/logs (app.log, console.log, gateway.log, build.log).
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import hashlib
import json
import logging
import logging.handlers
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import app_window as aw  # noqa: E402  (one window, one tray app per port)
import start_celeste as sc  # noqa: E402  (port + process helpers shared with the CLI script)

REPO = Path(__file__).resolve().parent.parent
APP_DIR = Path.home() / ".hermes" / "agentic-os"
LOG_DIR = APP_DIR / "logs"
ICON = APP_DIR / "dark-horses.ico"
SPLASH = Path(__file__).resolve().parent / "app" / "starting.html"
ORB = Path(__file__).resolve().parent / "orb.py"  # the floating orb's window controller
JOBS_DIR = APP_DIR / "requests"          # the Console drops Update/Restart Celeste requests here
JOB_FILE = APP_DIR / "hermes-job.json"   # progress of the current or last job, read by Settings
HEARTBEAT = APP_DIR / "tray-heartbeat.json"
UPDATE_CHECK = APP_DIR / "hermes-update-check.json"  # last "is a Celeste update out?" answer
UPDATER_SETTINGS = APP_DIR / "updater-settings.json"  # release wait, overnight install (Settings writes it)
UPDATER_MUTEX = r"Local\AgenticOS-Updater"  # held by scripts/updater.py while it runs
HERMES_CHECK_EVERY_S = 12 * 3600
# An external Hermes update script drops this file while it owns Hermes: {"pid": n, "until": epoch, "why": "..."}.
# While it is valid the tray never starts or restarts the gateway (a relaunch mid-update fights the updater).
UPDATE_HOLD = APP_DIR / "update-hold.json"
SLOTS = (".next-app-a", ".next-app-b")
LEGACY_SLOT = ".next"  # what plain `npm run build` produces; last-resort fallback
SOURCES = ("app", "components", "lib", "hooks", "styles", "public", "middleware.ts", "next.config.mjs",
           "package.json", "package-lock.json", "tailwind.config.ts", "postcss.config.mjs", "tsconfig.json")
NO_WINDOW = 0x08000000
DETACHED = 0x00000008 | 0x00000200

TICK_S = 10                 # health check interval
FAILS_BEFORE_RESTART = 3    # consecutive failed checks (~30 s) before a restart
MAX_RESTARTS = 5            # per RESTART_WINDOW_S; then stop trying and say so
RESTART_WINDOW_S = 600
IDLE_WAIT_S = 30 * 60       # how long a finished build waits for Hermes to go idle before swapping
BUILD_TIMEOUT_S = 20 * 60

log = logging.getLogger("agentic-os")


# --------------------------------------------------------------------------- config

def update_hold() -> str | None:
    """Reason string while a valid update hold is in place, else None. Expired or dead-owner holds are ignored."""
    try:
        h = json.loads(UPDATE_HOLD.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if time.time() > float(h.get("until", 0)):
        return None
    pid = int(h.get("pid") or 0)
    if pid:
        k32 = ctypes.windll.kernel32
        hp = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not hp:
            return None  # owner is gone: stale hold
        code = ctypes.c_ulong()
        alive = k32.GetExitCodeProcess(hp, ctypes.byref(code)) and code.value == 259  # STILL_ACTIVE
        k32.CloseHandle(hp)
        if not alive:
            return None
    return str(h.get("why") or "Hermes update in progress")


def updater_settings() -> dict:
    """How Celeste updates: wait_days on brand-new releases; overnight auto-install between night_from and night_to."""
    s = {"wait_days": 3, "overnight": False, "night_from": 2, "night_to": 5}
    try:
        s.update(json.loads(UPDATER_SETTINGS.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        pass
    return s


def read_config() -> dict:
    try:
        return json.loads((APP_DIR / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def profile_dir(profile: str) -> Path:
    root = Path(os.environ.get("LOCALAPPDATA", "")) / "hermes"
    if not root.exists():
        root = Path.home() / ".hermes"
    return root if profile == "default" else root / "profiles" / profile


def profile_env(profile: str, name: str) -> str | None:
    try:
        for line in (profile_dir(profile) / ".env").read_text(encoding="utf-8").splitlines():
            m = re.match(r"\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$", line)
            if m and m.group(1) == name and m.group(2):
                return m.group(2).strip("'\"")
    except OSError:
        pass
    return None


def node_exe() -> str:
    bundled = Path(os.environ.get("LOCALAPPDATA", "")) / "hermes" / "node" / "node.exe"
    return str(bundled) if bundled.exists() else (shutil.which("node") or "node")


def setup_logging() -> None:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    h = logging.handlers.RotatingFileHandler(LOG_DIR / "app.log", maxBytes=2_000_000, backupCount=2, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(h)
    if sys.stdout:
        log.addHandler(logging.StreamHandler(sys.stdout))
    log.setLevel(logging.INFO)


def open_log(name: str):
    """Append to a service log, rolling it over at 5 MB."""
    p = LOG_DIR / name
    try:
        if p.exists() and p.stat().st_size > 5_000_000:
            p.replace(p.with_suffix(".log.1"))
    except OSError:
        pass
    return open(p, "a", encoding="utf-8", errors="replace")


def git_in(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True, errors="replace",
                          creationflags=NO_WINDOW, timeout=120).stdout


def explain_update_failure(out: str, code: int) -> str:
    """The reason a `hermes update` failed, in plain words."""
    text = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", out or "")
    if code == 124:
        return "It took longer than 30 minutes and was stopped."
    if code == 0:
        return ""
    checks = [
        (r"venv.?holder|being used by another process|WinError 32|Access is denied|PermissionError",
         "Another program was still using Hermes' files."),
        (r"Could not resolve host|getaddrinfo failed|Connection (timed out|refused|reset)|network is unreachable|"
         r"SSL|HTTPSConnectionPool", "Couldn't reach the internet to download it."),
        (r"CONFLICT|merge conflict|would be overwritten|local changes", "Local edits to Hermes clash with the new version."),
        (r"No space left|disk (is )?full|ENOSPC", "The disk is full."),
        (r"update is still running|update.*in progress|lock (is )?held", "Another update was already running."),
        (r"ModuleNotFoundError|ImportError|Failed to (build|install)|pip|uv.*error", "Installing its Python packages failed."),
    ]
    for pat, msg in checks:
        if re.search(pat, text, re.I):
            return msg
    last = [l.strip() for l in text.splitlines() if l.strip()]
    return f"Hermes said: {last[-1][:200]}" if last else f"It stopped with code {code}."


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True, check=True,
                          creationflags=NO_WINDOW, timeout=30).stdout


# --------------------------------------------------------------------------- build fingerprint

def fingerprint() -> dict:
    """What the Console source looks like now: commit plus every uncommitted change under SOURCES."""
    paths = [s for s in SOURCES if (REPO / s).exists()]
    h = hashlib.sha256()
    try:
        head = git("rev-parse", "HEAD").strip()
        h.update(head.encode())
        dirty = sorted(p for p in git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--", *paths)
                       .split("\0") if p)
        for entry in dirty:
            rel = entry[3:]
            h.update(entry.encode())
            f = REPO / rel
            if f.is_file():
                h.update(hashlib.sha256(f.read_bytes()).digest())
        return {"fingerprint": h.hexdigest()[:20], "commit": head[:12], "dirty": bool(dirty)}
    except (OSError, subprocess.SubprocessError):
        for s in paths:  # no git: fall back to file sizes and times
            base = REPO / s
            for f in sorted(base.rglob("*") if base.is_dir() else [base]):
                if f.is_file():
                    st = f.stat()
                    h.update(f"{f.relative_to(REPO)}:{st.st_size}:{st.st_mtime_ns}".encode())
        return {"fingerprint": h.hexdigest()[:20], "commit": None, "dirty": None}


def slot_stamp(slot: str) -> dict | None:
    d = REPO / slot
    if not (d / "BUILD_ID").exists():
        return None
    try:
        return json.loads((d / "aos-build.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}  # built, but not by this app


# --------------------------------------------------------------------------- HTTP

def get_json(url: str, timeout: float = 5, headers: dict | None = None) -> dict | None:
    try:
        req = urllib.request.Request(url, headers=headers or {})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except (OSError, ValueError, urllib.error.URLError):
        return None


def get_status(url: str, timeout: float = 15) -> tuple[int, str]:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return r.status, r.read(400_000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except (OSError, urllib.error.URLError):
        return 0, ""


# --------------------------------------------------------------------------- windows

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
shell32 = ctypes.windll.shell32

WNDENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
user32.EnumWindows.argtypes = [WNDENUMPROC, wt.LPARAM]
user32.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
user32.GetClassNameW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
user32.IsWindowVisible.argtypes = [wt.HWND]
user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
user32.SetForegroundWindow.argtypes = [wt.HWND]
user32.IsIconic.argtypes = [wt.HWND]
user32.FindWindowW.argtypes = [wt.LPCWSTR, wt.LPCWSTR]
user32.FindWindowW.restype = wt.HWND
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]


def find_app_window(include_hidden: bool = False, port: int | None = None) -> int | None:
    """The Console's app window (scripts/app_window.py). include_hidden also finds it while it is folded into the orb."""
    return aw.find(port or int(read_config().get("port") or 18443), include_hidden)


def focus_window(hwnd: int) -> None:
    aw.focus(hwnd)


def file_url(p: Path) -> str:
    return "file:///" + str(p).replace("\\", "/").replace(" ", "%20")


# --------------------------------------------------------------------------- tray icon

LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("style", wt.UINT), ("lpfnWndProc", WNDPROC), ("cbClsExtra", ctypes.c_int),
                ("cbWndExtra", ctypes.c_int), ("hInstance", wt.HINSTANCE), ("hIcon", wt.HICON),
                ("hCursor", wt.HANDLE), ("hbrBackground", wt.HBRUSH), ("lpszMenuName", wt.LPCWSTR),
                ("lpszClassName", wt.LPCWSTR), ("hIconSm", wt.HICON)]


class NOTIFYICONDATAW(ctypes.Structure):
    _fields_ = [("cbSize", wt.DWORD), ("hWnd", wt.HWND), ("uID", wt.UINT), ("uFlags", wt.UINT),
                ("uCallbackMessage", wt.UINT), ("hIcon", wt.HICON), ("szTip", wt.WCHAR * 128),
                ("dwState", wt.DWORD), ("dwStateMask", wt.DWORD), ("szInfo", wt.WCHAR * 256),
                ("uTimeout", wt.UINT), ("szInfoTitle", wt.WCHAR * 64), ("dwInfoFlags", wt.DWORD),
                ("guidItem", ctypes.c_byte * 16), ("hBalloonIcon", wt.HICON)]


user32.DefWindowProcW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.DefWindowProcW.restype = LRESULT
user32.RegisterClassExW.argtypes = [ctypes.POINTER(WNDCLASSEXW)]
user32.CreateWindowExW.argtypes = [wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD, ctypes.c_int, ctypes.c_int,
                                   ctypes.c_int, ctypes.c_int, wt.HWND, wt.HMENU, wt.HINSTANCE, wt.LPVOID]
user32.CreateWindowExW.restype = wt.HWND
user32.LoadImageW.argtypes = [wt.HINSTANCE, wt.LPCWSTR, wt.UINT, ctypes.c_int, ctypes.c_int, wt.UINT]
user32.LoadImageW.restype = wt.HANDLE
user32.LoadIconW.argtypes = [wt.HINSTANCE, wt.LPVOID]
user32.LoadIconW.restype = wt.HICON
user32.CreatePopupMenu.restype = wt.HMENU
user32.AppendMenuW.argtypes = [wt.HMENU, wt.UINT, ctypes.c_size_t, wt.LPCWSTR]
user32.TrackPopupMenu.argtypes = [wt.HMENU, wt.UINT, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.HWND, wt.LPVOID]
user32.DestroyMenu.argtypes = [wt.HMENU]
user32.DestroyWindow.argtypes = [wt.HWND]
user32.GetMessageW.argtypes = [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT]
user32.TranslateMessage.argtypes = [ctypes.POINTER(wt.MSG)]
user32.DispatchMessageW.argtypes = [ctypes.POINTER(wt.MSG)]
user32.RegisterWindowMessageW.argtypes = [wt.LPCWSTR]
shell32.Shell_NotifyIconW.argtypes = [wt.DWORD, ctypes.POINTER(NOTIFYICONDATAW)]
kernel32.GetModuleHandleW.restype = wt.HMODULE
kernel32.CreateMutexW.argtypes = [wt.LPVOID, wt.BOOL, wt.LPCWSTR]
kernel32.CreateMutexW.restype = wt.HANDLE

WM_DESTROY, WM_CLOSE, WM_COMMAND, WM_USER, WM_APP = 0x0002, 0x0010, 0x0111, 0x0400, 0x8000
WM_LBUTTONUP, WM_RBUTTONUP = 0x0202, 0x0205
NIN_BALLOONUSERCLICK = WM_USER + 5
WM_TRAY = WM_APP + 1
WM_REMOTE = WM_APP + 2   # wParam = remote command index (second instance / CLI -> running app)
REMOTE_CMDS = ("open", "restart_console", "rebuild", "quit", "quit_all")
NIM_ADD, NIM_MODIFY, NIM_DELETE = 0, 1, 2
NIF_MESSAGE, NIF_ICON, NIF_TIP, NIF_INFO = 1, 2, 4, 0x10
NIIF_INFO, NIIF_WARNING, NIIF_ERROR = 1, 2, 3
MF_STRING, MF_GRAYED, MF_CHECKED, MF_SEPARATOR = 0, 1, 8, 0x800
TPM_RIGHTBUTTON, TPM_RETURNCMD, TPM_NONOTIFY = 0x2, 0x100, 0x80


class Tray:
    """A notification-area icon with a right-click menu, drawn with plain Win32 calls."""

    def __init__(self, class_name: str, on_command, menu_items):
        self.on_command = on_command          # callable(cmd: str)
        self.menu_items = menu_items          # callable() -> [(label, cmd | None, flags)]
        self._proc = WNDPROC(self._wndproc)   # keep a reference: ctypes callbacks die with their object
        self._taskbar_created = -1            # set before CreateWindowEx: it sends messages straight away
        hinst = kernel32.GetModuleHandleW(None)
        wc = WNDCLASSEXW(cbSize=ctypes.sizeof(WNDCLASSEXW), lpfnWndProc=self._proc, hInstance=hinst,
                         lpszClassName=class_name)
        user32.RegisterClassExW(ctypes.byref(wc))
        self.hwnd = user32.CreateWindowExW(0, class_name, "Dark Horse", 0, 0, 0, 0, 0, None, None, hinst, None)
        self._taskbar_created = user32.RegisterWindowMessageW("TaskbarCreated")
        self.icon_ok = self._load_icon()
        self.icon_warn = user32.LoadIconW(None, ctypes.c_void_p(32515))  # IDI_WARNING
        self._icon = self.icon_ok
        self._tip = "Dark Horse"
        self._add()

    def _load_icon(self):
        if ICON.exists():
            h = user32.LoadImageW(None, str(ICON), 1, 16, 16, 0x10)  # IMAGE_ICON, LR_LOADFROMFILE
            if h:
                return h
        return user32.LoadIconW(None, ctypes.c_void_p(32512))  # IDI_APPLICATION

    def _nid(self, flags: int) -> NOTIFYICONDATAW:
        nid = NOTIFYICONDATAW(cbSize=ctypes.sizeof(NOTIFYICONDATAW), hWnd=self.hwnd, uID=1, uFlags=flags,
                              uCallbackMessage=WM_TRAY, hIcon=self._icon)
        nid.szTip = self._tip[:127]
        return nid

    def _add(self) -> None:
        shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(self._nid(NIF_MESSAGE | NIF_ICON | NIF_TIP)))

    def update(self, tip: str, warn: bool) -> None:
        self._tip, self._icon = tip, (self.icon_warn if warn else self.icon_ok)
        shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(self._nid(NIF_ICON | NIF_TIP)))

    def notify(self, title: str, text: str, level: int = NIIF_INFO) -> None:
        nid = self._nid(NIF_INFO)
        nid.szInfoTitle, nid.szInfo, nid.dwInfoFlags = title[:63], text[:255], level
        shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(nid))

    def close(self) -> None:
        user32.PostMessageW(self.hwnd, WM_CLOSE, 0, 0)

    def _menu(self) -> None:
        menu = user32.CreatePopupMenu()
        cmds: dict[int, str] = {}
        for i, (label, cmd, flags) in enumerate(self.menu_items(), start=1):
            if label == "-":
                user32.AppendMenuW(menu, MF_SEPARATOR, 0, None)
                continue
            user32.AppendMenuW(menu, MF_STRING | flags | (0 if cmd else MF_GRAYED), i, label)
            if cmd:
                cmds[i] = cmd
        pt = wt.POINT()
        user32.GetCursorPos(ctypes.byref(pt))
        user32.SetForegroundWindow(self.hwnd)  # or the menu won't close on an outside click
        chosen = user32.TrackPopupMenu(menu, TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY, pt.x, pt.y, 0,
                                       self.hwnd, None)
        user32.PostMessageW(self.hwnd, 0, 0, 0)
        user32.DestroyMenu(menu)
        if chosen in cmds:
            self.on_command(cmds[chosen])

    def _wndproc(self, hwnd, msg, wparam, lparam):
        try:
            if msg == WM_TRAY:
                if lparam == WM_LBUTTONUP or lparam == NIN_BALLOONUSERCLICK:
                    self.on_command("open")
                elif lparam == WM_RBUTTONUP:
                    self._menu()
                return 0
            if msg == WM_REMOTE:
                if 0 <= wparam < len(REMOTE_CMDS):
                    self.on_command(REMOTE_CMDS[wparam])
                return 0
            if msg == self._taskbar_created:  # Explorer restarted: put the icon back
                self._add()
                return 0
            if msg == WM_CLOSE:
                user32.DestroyWindow(hwnd)
                return 0
            if msg == WM_DESTROY:
                shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(self._nid(0)))
                user32.PostQuitMessage(0)
                return 0
        except Exception:  # an exception escaping a ctypes callback kills the message loop silently
            log.exception("tray handler failed")
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    def run(self) -> None:
        msg = wt.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))


# --------------------------------------------------------------------------- the app

class App:
    def __init__(self, port: int, gateway: bool, background: bool):
        cfg = read_config()
        self.port = port
        self.url = f"http://127.0.0.1:{port}/"
        self.gateway_on = gateway
        self.background = background
        self.profile = os.environ.get("HERMES_PROFILE") or cfg.get("hermes_profile") or "default"
        self.gw_url = (cfg.get("hermes_api_url") or "http://127.0.0.1:8642").rstrip("/")
        self.gw_port = int(re.search(r":(\d+)", self.gw_url).group(1)) if re.search(r":(\d+)", self.gw_url) else 8642
        self.state_file = APP_DIR / f"app-state-{port}.json"
        self.status_file = LOG_DIR / f"launch-status-{port}.js"
        self.cmds: queue.Queue[str] = queue.Queue()
        self.lock = threading.RLock()
        self.console_proc: subprocess.Popen | None = None
        self.gateway_proc: subprocess.Popen | None = None
        self.served_slot: str | None = None
        self.status = {"console": "starting", "gateway": "starting" if gateway else "not watched",
                       "model": "unknown", "message": ""}
        self.console_fails = 0
        self.gateway_fails = 0
        self.restarts: dict[str, list[float]] = {"console": [], "gateway": []}
        self.gave_up: set[str] = set()
        self.gateway_retry_after = 0.0
        self.gateway_retry_delay = 30.0
        self.gateway_starting = False
        self.building = False
        self.swapping = False
        self.update_ready: dict | None = None
        self.notified: set[str] = set()
        self.paused_until = 0.0
        self.tray: Tray | None = None
        self.stopping = threading.Event()
        self.job_active = False
        self.job: dict = {}
        self.last_hermes_check = 0.0
        self.orb_proc: subprocess.Popen | None = None

    # ---- persistence and status

    def load_state(self) -> dict:
        try:
            return json.loads(self.state_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def save_state(self, **kv) -> None:
        s = self.load_state()
        s.update(kv)
        self.state_file.write_text(json.dumps(s, indent=2), encoding="utf-8")

    def set_status(self, message: str, **kv) -> None:
        self.status.update(kv)
        self.status["message"] = message
        self.status["at"] = time.time()
        if message:
            log.info(message)
        try:  # the splash page reads this file every 2 s (a script tag works from file://)
            self.status_file.write_text(f"window.AOS_STATUS = {json.dumps(self.status)};", encoding="utf-8")
        except OSError:
            pass
        self.refresh_tray()

    def refresh_tray(self) -> None:
        if not self.tray:
            return
        s = self.status
        problems = [f"Console {s['console']}" if s["console"] not in ("running",) else "",
                    f"Hermes {s['gateway']}" if s["gateway"] not in ("running", "not watched") else "",
                    "model failing" if s["model"] in ("down", "degraded") else ""]
        problems = [p for p in problems if p]
        tip = "Dark Horse: " + (", ".join(problems) if problems else "running")
        if self.update_ready:
            tip += " (update ready)"
        self.tray.update(tip, warn=bool(problems) and s["console"] not in ("starting", "building", "updating"))

    def toast(self, key: str, title: str, text: str, level: int = NIIF_INFO, once: bool = True) -> None:
        if once and key in self.notified:
            return
        self.notified.add(key)
        log.info("notify: %s: %s", title, text)
        if self.tray:
            self.tray.notify(title, text, level)

    # ---- windows

    def open_window(self) -> None:
        """Focus the open window, or open the one window there may be."""
        log.info("open window: %s", aw.open_or_focus(self.port, self.launch_window, self.show_window))

    def show_window(self, hwnd: int) -> None:
        if not user32.IsWindowVisible(hwnd) and self.orb_cmd({"cmd": "restore"}):
            return  # folded into the orb: let it unfold
        focus_window(hwnd)

    def launch_window(self) -> bool:
        if self.console_healthy():
            return sc.open_app_window(self.url)
        q = f"?url={self.url}&status={file_url(self.status_file)}&logs={file_url(LOG_DIR)}"
        return sc.open_app_window(file_url(SPLASH) + q)

    # ---- the floating orb (scripts/orb.py)

    def orb_prefs(self) -> dict:
        try:
            return json.loads((APP_DIR / "orb.json").read_text(encoding="utf8"))
        except Exception:
            return {}

    def ensure_orb(self) -> None:
        """Keep the orb's controller running beside the app (it is single-instance per port)."""
        if not ORB.exists() or (self.orb_proc and self.orb_proc.poll() is None):
            return
        pyw = Path(sys.executable).with_name("pythonw.exe")
        try:
            title = os.environ.get("AOS_WINDOW_TITLE")
            self.orb_proc = subprocess.Popen([str(pyw if pyw.exists() else sys.executable), str(ORB), "--port", str(self.port),
                                              *(["--app-title", title] if title else [])],
                                             cwd=str(REPO), creationflags=NO_WINDOW)
            log.info("orb controller started (pid %s)", self.orb_proc.pid)
        except Exception:
            log.exception("could not start the orb")

    def stop_orb(self) -> None:
        # Capture descendants before WM_CLOSE: once the controller exits, their parent links
        # may no longer lead back to its PID, so a later tree walk can miss an orphan.
        tree = sc.child_tree(self.orb_proc.pid) if self.orb_proc and self.orb_proc.poll() is None else []
        hwnd = user32.FindWindowW(f"AgenticOSOrb-{self.port}", None)
        if hwnd:
            user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)  # lets it put the OS window back first
        if self.orb_proc and self.orb_proc.poll() is None:
            try:
                self.orb_proc.wait(4)
            except subprocess.TimeoutExpired:
                # child_tree is already ordered children-first and includes the controller last.
                for pid in tree:
                    sc.terminate(pid)
            else:
                # A graceful controller exit can still leave helper processes behind.
                for pid in tree[:-1]:
                    sc.terminate(pid)
            self.orb_proc.wait(timeout=5)

    def orb_cmd(self, body: dict) -> bool:
        """Send the orb controller a command (same shape the /orb page uses)."""
        try:
            port = json.loads((APP_DIR / f"orb-{self.port}.json").read_text(encoding="utf8"))["port"]
            token = (APP_DIR / "token").read_text(encoding="utf8").strip()
            req = urllib.request.Request(f"http://127.0.0.1:{port}/cmd", data=json.dumps(body).encode(), method="POST",
                                         headers={"content-type": "application/json", "x-aos-token": token})
            with urllib.request.urlopen(req, timeout=4):
                return True
        except Exception:
            return False

    # ---- console

    def console_health(self) -> dict | None:
        h = get_json(self.url + "api/health", timeout=8)
        return h if h and h.get("name") == "agentic-os-console" else None

    def console_healthy(self) -> bool:
        return self.console_health() is not None

    def assets_ok(self) -> bool:
        """The page loads and its stylesheets exist: the check that catches a half-swapped build."""
        code, html = get_status(self.url, timeout=60)
        if code != 200:
            log.warning("page check: GET / returned %s", code)
            return False
        css = re.findall(r'href="(/_next/static/[^"]+?\.css)"', html)
        for href in css[:3]:
            c, _ = get_status(self.url.rstrip("/") + href, timeout=15)
            if c != 200:
                log.warning("page check: %s returned %s", href, c)
                return False
        return True

    def start_console(self, slot: str) -> bool:
        with self.lock:
            if not sc.free_port("console", self.port):
                self.set_status(f"Port {self.port} is held by a process that won't stop.", console="blocked")
                return False
            env = dict(os.environ, NEXT_DIST_DIR=slot)
            out = open_log("console.log")
            out.write(f"\n==== {time.ctime()} start {slot} on {self.port}\n")
            out.flush()
            self.console_proc = subprocess.Popen(
                [node_exe(), "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", str(self.port)],
                cwd=REPO, env=env, stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                creationflags=DETACHED)
            self.served_slot = slot
        deadline = time.time() + 90
        while time.time() < deadline:
            if self.console_proc.poll() is not None:
                break
            if self.console_healthy():
                if self.assets_ok():
                    self.console_fails = 0
                    self.set_status(f"Console running ({slot}).", console="running")
                    return True
                break
            time.sleep(1)
        self.set_status(f"The Console didn't come up from {slot}. See console.log.", console="down")
        self.stop_console()
        return False

    def stop_console(self) -> None:
        with self.lock:
            if self.console_proc and self.console_proc.poll() is None:
                for p in sc.child_tree(self.console_proc.pid):
                    sc.terminate(p)
            self.console_proc = None
            sc.free_port("console", self.port)

    def current_slot(self, fp: dict) -> str | None:
        for slot in SLOTS:
            st = slot_stamp(slot)
            if st and st.get("fingerprint") == fp["fingerprint"]:
                return slot
        return None

    def fallback_slots(self) -> list[str]:
        """Built slots, newest first, then the legacy .next."""
        built = [(s, slot_stamp(s)) for s in SLOTS]
        built = sorted([(s, st) for s, st in built if st is not None], key=lambda x: -(x[1].get("built_at") or 0))
        out = [s for s, _ in built]
        if (REPO / LEGACY_SLOT / "BUILD_ID").exists():
            out.append(LEGACY_SLOT)
        return out

    def build(self, fp: dict) -> str | None:
        """Build into the slot that isn't being served. Returns the slot, or None on failure."""
        target = next((s for s in SLOTS if s != self.served_slot), SLOTS[0])
        other = next((s for s in SLOTS if s != target), None)
        self.building = True
        self.set_status("Building the latest Console. This takes a minute or two.", console=self.status["console"])
        try:
            d = REPO / target
            shutil.rmtree(d, ignore_errors=True)
            if other and (REPO / other / "cache").exists():  # reuse the compiler cache: much faster
                shutil.copytree(REPO / other / "cache", d / "cache", dirs_exist_ok=True)
            out = open_log("build.log")
            out.write(f"\n==== {time.ctime()} build {target} {fp}\n")
            out.flush()
            # `next build` rewrites tsconfig.json to include <distDir>/types; put it back so the
            # source (and its fingerprint) don't change just because a build ran.
            tsconfig = REPO / "tsconfig.json"
            saved = tsconfig.read_bytes() if tsconfig.exists() else None
            try:
                r = subprocess.run([node_exe(), "node_modules/next/dist/bin/next", "build"], cwd=REPO,
                                   env=dict(os.environ, NEXT_DIST_DIR=target, NEXT_TELEMETRY_DISABLED="1"),
                                   stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                   creationflags=NO_WINDOW, timeout=BUILD_TIMEOUT_S)
            finally:
                out.close()
                if saved is not None and tsconfig.read_bytes() != saved:
                    tsconfig.write_bytes(saved)
            if r.returncode != 0 or not (d / "BUILD_ID").exists():
                self.set_status("The latest code didn't build. See build.log.")
                return None
            (d / "aos-build.json").write_text(json.dumps({**fp, "built_at": time.time()}), encoding="utf-8")
            log.info("built %s", target)
            return target
        except (OSError, subprocess.SubprocessError) as e:
            self.set_status(f"Build failed: {e}")
            return None
        finally:
            self.building = False

    def gateway_idle(self) -> bool:
        key = profile_env(self.profile, "API_SERVER_KEY")
        h = get_json(self.gw_url + "/health/detailed", headers={"Authorization": f"Bearer {key}"} if key else None)
        return not h or not h.get("active_agents")

    def swap_to(self, slot: str) -> bool:
        previous = self.served_slot if self.served_slot and self.served_slot != slot else None
        self.swapping = True
        try:
            self.set_status(f"Switching the Console to the new build ({slot}).", console="updating")
            self.stop_console()
            if self.start_console(slot):
                self.save_state(slot=slot)
                return True
            for back in [s for s in [previous, *self.fallback_slots()] if s and s != slot]:
                self.set_status(f"The new build didn't start. Rolling back to {back}.", console="updating")
                if self.start_console(back):
                    self.toast(f"rollback:{slot}", "Dark Horse", "The new build didn't start, so the previous one is "
                               "back. Details in console.log.", NIIF_WARNING, once=False)
                    return False
            self.set_status("No build would start. See console.log and build.log.", console="down")
            return False
        finally:
            self.swapping = False

    def update(self, fp: dict, wait_idle: bool) -> None:
        """Build the current source into the spare slot and swap it in."""
        if self.building:
            return
        slot = self.build(fp)
        if not slot:
            running = self.console_healthy()
            self.toast(f"buildfail:{fp['fingerprint']}", "Dark Horse couldn't build the latest code",
                       "Still on the previous version." if running else "Open the tray menu > Open logs.",
                       NIIF_WARNING)
            if not running:
                self.set_status("The latest code didn't build and no earlier build exists. See build.log.",
                                console="down")
            return
        if wait_idle:
            deadline = time.time() + IDLE_WAIT_S
            while not self.gateway_idle() and time.time() < deadline and not self.stopping.is_set():
                self.set_status("New build ready. Waiting for the current reply to finish before switching.")
                time.sleep(15)
        if self.stopping.is_set():
            return
        if self.swap_to(slot):
            self.update_ready = None
            self.notified.discard("ready")
            self.toast(f"updated:{fp['fingerprint']}", "Dark Horse updated",
                       f"Now running {fp.get('commit') or 'the latest code'}{' (with local changes)' if fp.get('dirty') else ''}.")

    def ensure_console(self) -> None:
        fp = fingerprint()
        h = self.console_health()
        if h:
            stamp = (h.get("build") or {}).get("stamp") or {}
            if stamp.get("fingerprint") == fp["fingerprint"]:
                self.served_slot = (h.get("build") or {}).get("dist_dir")
                self.set_status("Console already running the latest build.", console="running")
                return
            log.info("running Console is stale or unstamped (%s); updating in the background", h.get("build"))
            self.set_status("Console running. Building the latest version in the background.", console="running")
            threading.Thread(target=self.update, args=(fp, True), daemon=True).start()
            return
        slot = self.current_slot(fp)
        if slot and self.start_console(slot):
            self.save_state(slot=slot)
            return
        for old in self.fallback_slots():
            if old != slot and self.start_console(old):  # serve something now, update behind it
                threading.Thread(target=self.update, args=(fp, True), daemon=True).start()
                return
        self.update(fp, wait_idle=False)  # first run: nothing to serve until this build finishes

    def restart_console(self, reason: str) -> None:
        now = time.time()
        recent = [t for t in self.restarts["console"] if now - t < RESTART_WINDOW_S]
        if len(recent) >= MAX_RESTARTS:
            if "console" not in self.gave_up:
                self.gave_up.add("console")
                self.set_status("The Console keeps crashing. Stopped restarting it.", console="crashing")
                self.toast("gaveup:console", "Dark Horse keeps crashing",
                           "Stopped restarting it. Tray menu > Open logs, then Restart Console.", NIIF_ERROR,
                           once=False)
            return
        self.restarts["console"] = recent + [now]
        self.set_status(f"Restarting the Console: {reason}.", console="restarting")
        fp = fingerprint()
        candidates = [s for s in [self.current_slot(fp), self.served_slot, *self.fallback_slots()] if s]
        for slot in dict.fromkeys(candidates):
            if (REPO / slot / "BUILD_ID").exists() and self.start_console(slot):
                self.toast(f"restart:{now}", "Dark Horse", f"The Console stopped answering ({reason}) and was "
                           "restarted.", NIIF_WARNING, once=False)
                return
        self.set_status("The Console won't start from any build. See console.log.", console="down")

    # ---- gateway

    def start_gateway_async(self) -> None:
        """Start Hermes without holding Console startup behind its slow first boot."""
        with self.lock:
            if self.gateway_starting:
                return
            self.gateway_starting = True
        self.set_status("Starting Hermes in the background.", gateway="starting")

        def start() -> None:
            try:
                self.start_gateway()
            finally:
                self.gateway_starting = False

        threading.Thread(target=start, name="Hermes startup", daemon=True).start()

    def gateway_up(self) -> bool:
        return sc.listening(self.gw_port) and sc.responsive(self.gw_port)

    @staticmethod
    def hermes_updating() -> bool:
        """True while `hermes update` (or an update script) runs: Hermes is down on purpose, so leave it alone.
        Restarting the gateway mid-update fights the updater for the venv and can wreck the update."""
        ps = ("Get-CimInstance Win32_Process -Filter \"name like 'python%' or name like 'hermes%'\" | "
              "ForEach-Object { $_.CommandLine }")
        try:
            out = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True,
                                 errors="replace", timeout=30, creationflags=NO_WINDOW,
                                 stdin=subprocess.DEVNULL).stdout or ""
        except (OSError, subprocess.SubprocessError):
            return False
        # Only the real installer counts. A wrapper script that waits for the gateway must not,
        # or the tray waits on it while it waits on the tray.
        return any(re.search(r"hermes(_cli\.main|\.exe)?\"?\s+update\b|_update_takeover", line, re.I)
                   and not re.search(r"--(version|check|list-venv-holders)\b", line)
                   for line in out.splitlines())

    def gateway_failure_reason(self) -> str:
        """Why the last gateway start died, from the tail of gateway.log, in plain words."""
        try:
            tail = (LOG_DIR / "gateway.log").read_text(encoding="utf-8", errors="replace")[-6000:]
            tail = tail[tail.rfind("==== "):]
        except OSError:
            return "See gateway.log."
        p = self.profile
        if "does not get a gateway of its own" in tail:
            return (f"This Hermes version won't run a separate gateway for the '{p}' profile. Fix once: set "
                    f"gateway.standalone: true in the {p} profile's config.yaml, then Restart Hermes from the tray.")
        if "update is still running" in tail or "pulled new code but did not restart" in tail:
            return "A Hermes update is unfinished. Run `hermes update` once, then Restart Hermes from the tray."
        if re.search(r"address already in use|10048", tail, re.I):
            return f"Port {self.gw_port} is taken by another program."
        if re.search(r"ModuleNotFoundError|ImportError", tail):
            return "Hermes is missing a Python package (often after an update). Run `hermes update`."
        last = [l.strip() for l in tail.splitlines() if l.strip() and not l.startswith("====")]
        return (last[-1][:200] if last else "It exited without saying why.") + " (gateway.log)"

    def start_gateway(self, ignore_hold: bool = False) -> bool:
        if update_hold() and not ignore_hold:
            self.set_status(f"{update_hold()}. Not starting Hermes until it finishes.", gateway="updating")
            return False
        exe = profile_dir("default") / "hermes-agent" / "venv" / "Scripts" / "hermes.exe"
        if not exe.exists():
            self.set_status(f"Hermes isn't installed where expected ({exe}).", gateway="missing")
            return False
        with self.lock:
            if sc.listening(self.gw_port) and not sc.free_port("gateway", self.gw_port):
                self.set_status(f"Port {self.gw_port} is held by a process that won't stop.", gateway="blocked")
                return False
            out = open_log("gateway.log")
            out.write(f"\n==== {time.ctime()} start gateway ({self.profile})\n")
            out.flush()
            args = [str(exe)] + ([] if self.profile == "default" else ["-p", self.profile])
            # Keep the supervised gateway out of sight; its output still goes to gateway.log.
            # DETACHED_PROCESS leaves console-subsystem descendants free to create a visible console.
            self.gateway_proc = subprocess.Popen(args + ["gateway", "run", "--accept-hooks"], stdout=out,
                                                 stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                                 creationflags=subprocess.CREATE_NO_WINDOW)
        # A Hermes folder's first start can spend minutes setting up its components before it listens.
        # While the process is alive and working, wait for it (up to 6 minutes) instead of starting a
        # second one next to it; past that, stop it so the next try starts clean.
        started = time.time()
        while time.time() - started < 360:
            if self.gateway_proc.poll() is not None:
                break
            if sc.listening(self.gw_port):
                self.gateway_fails = 0
                self.set_status("Hermes running.", gateway="running")
                return True
            if time.time() - started > 120 and int(time.time() - started) % 30 == 0:
                self.set_status("Hermes is still starting (setting up its components the first time).",
                                gateway="starting")
            time.sleep(1)
        if self.gateway_proc.poll() is None:
            for p in sc.child_tree(self.gateway_proc.pid):
                sc.terminate(p)
        self.set_status(f"Hermes didn't start. {self.gateway_failure_reason()}", gateway="down")
        return False

    def restart_gateway(self, reason: str) -> None:
        now = time.time()
        recent = [t for t in self.restarts["gateway"] if now - t < RESTART_WINDOW_S]
        if len(recent) >= MAX_RESTARTS:
            if "gateway" not in self.gave_up:
                self.gave_up.add("gateway")
                why = self.gateway_failure_reason()
                self.set_status(f"Hermes keeps failing to start. Stopped retrying. {why}", gateway="crashing")
                self.toast("gaveup:gateway", "Hermes won't start", why, NIIF_ERROR, once=False)
            return
        self.restarts["gateway"] = recent + [now]
        self.gave_up.discard("gateway")  # five rapid failures pauses retries; the slow watchdog keeps trying
        self.set_status(f"Restarting Hermes: {reason}.", gateway="restarting")
        if self.bring_up_hermes():
            self.toast(f"gwrestart:{now}", "Dark Horse", f"Hermes stopped answering ({reason}) and was restarted.",
                       NIIF_WARNING, once=False)

    # ---- Update / Restart Celeste (Hermes) jobs, asked for from the Console or the tray
    #
    # The Console writes ~/.hermes/agentic-os/requests/<id>.json; this app runs the job (it is the
    # watchdog, so nothing fights it) and reports each step to hermes-job.json, which Settings shows.

    def heartbeat(self) -> None:
        try:
            HEARTBEAT.write_text(json.dumps({"at": time.time(), "port": self.port, "pid": os.getpid(),
                                             "job_active": self.job_active}), encoding="utf-8")
        except OSError:
            pass

    def poll_requests(self) -> None:
        if not JOBS_DIR.exists():
            return
        for f in sorted(JOBS_DIR.glob("*.json")):
            try:
                req = json.loads(f.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                f.unlink(missing_ok=True)
                continue
            if int(req.get("port") or self.port) != self.port:
                continue  # meant for another instance (a test one on a side port)
            f.unlink(missing_ok=True)
            self.start_job(str(req.get("action")), str(req.get("id") or int(time.time())))

    def start_job(self, action: str, jid: str) -> bool:
        if action not in ("check", "restart", "update", "rollback") or self.job_active or not self.gateway_on:
            return False
        if action in ("update", "rollback"):
            return self.launch_updater(jid, ["--rollback"] if action == "rollback" else [])
        self.job_active = True
        threading.Thread(target=self.run_job, args=(action, jid), daemon=True).start()
        return True

    def launch_updater(self, jid: str, extra: list[str] | None = None) -> bool:
        """Updates run in their own small window (scripts/updater.py) that shows progress to the end."""
        exe = Path(sys.executable)
        pyw = exe.with_name("pythonw.exe") if exe.with_name("pythonw.exe").exists() else exe
        here = Path(__file__).resolve().parent
        try:
            subprocess.Popen([str(pyw), str(here / "updater.py"), "--port", str(self.port), "--job", jid,
                              *(extra or [])],
                             cwd=str(here), creationflags=DETACHED, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError as e:
            log.error("could not start the updater: %s", e)
            self.toast("updater", "Celeste", f"Couldn't start the updater: {e}", NIIF_ERROR, once=False)
            return False
        log.info("updater started for job %s", jid)
        return True

    def job_save(self) -> None:
        try:
            tmp = JOB_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.job, indent=1), encoding="utf-8")
            tmp.replace(JOB_FILE)
        except OSError:
            pass

    def step(self, name: str) -> None:
        if not self.job_active or not self.job or "steps" not in self.job:
            log.info("celeste: %s", name)  # called outside a job (the watchdog's own restart)
            return
        for s in self.job["steps"]:
            if s["state"] == "running":
                s["state"] = "done"
        self.job["steps"].append({"name": name, "state": "running", "at": time.time()})
        self.job["detail"] = ""
        log.info("celeste job: %s", name)
        self.job_save()

    def finish(self, state: str, message: str, fix: str | None = None) -> None:
        for s in self.job["steps"]:
            if s["state"] == "running":
                s["state"] = "done" if state == "done" else "failed"
        self.job.update(state=state, message=message, fix=fix, ended=time.time(), detail="")
        log.info("celeste job %s: %s %s", state, message, fix or "")
        self.job_save()
        level = NIIF_INFO if state == "done" else NIIF_WARNING if state == "rolled_back" else NIIF_ERROR
        if self.job.get("action") != "check":
            self.toast(f"job:{self.job['id']}", "Celeste", f"{message} {fix or ''}".strip(), level, once=False)

    def run_job(self, action: str, jid: str) -> None:
        self.job = {"id": jid, "action": action, "state": "running", "started": time.time(), "steps": [],
                    "message": "", "fix": None, "detail": "", "log": str(LOG_DIR / "hermes-update.log")}
        self.job_save()
        self.set_status({"update": "Updating Celeste.", "restart": "Restarting Celeste.",
                         "check": "Checking for a Celeste update."}[action],
                        **({"gateway": "updating"} if action != "check" else {}))
        try:
            getattr(self, f"job_{action}")()
        except Exception as e:
            log.exception("celeste job failed")
            self.finish("failed", f"Something unexpected went wrong: {e}", "Details are in app.log.")
        finally:
            self.job_active = False
            self.gateway_fails = 0
            self.gave_up.discard("gateway")
            self.restarts["gateway"].clear()
            self.set_status("", gateway="running" if self.gateway_up() else "down")

    # -- helpers

    def hermes_home(self) -> Path:
        return profile_dir("default")

    def hermes_exe(self) -> Path:
        return self.hermes_home() / "hermes-agent" / "venv" / "Scripts" / "hermes.exe"

    def run_logged(self, args: list[str], timeout: int, cwd: Path | None = None,
                   env: dict | None = None) -> tuple[int, str]:
        """Run a command, appending its output to hermes-update.log and showing the latest line live."""
        out_lines: list[str] = []
        with open_log("hermes-update.log") as logf:
            logf.write(f"\n[{time.ctime()}] $ {' '.join(args)}\n")
            logf.flush()
            try:
                p = subprocess.Popen(args, cwd=cwd or (self.hermes_home() / "hermes-agent"), stdout=subprocess.PIPE,
                                     stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True, encoding="utf-8",
                                     errors="replace", creationflags=NO_WINDOW,
                                     env=dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1", NO_COLOR="1",
                                              **(env or {})))
            except OSError as e:
                logf.write(f"-> could not start: {e}\n")
                return 127, str(e)
            timed_out = threading.Event()

            def kill_tree():
                timed_out.set()
                for x in sc.child_tree(p.pid):
                    sc.terminate(x)

            killer = threading.Timer(timeout, kill_tree)
            killer.start()
            last_save = 0.0
            try:
                for line in p.stdout:
                    logf.write(line)
                    out_lines.append(line)
                    clean = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", line).strip()
                    if clean:
                        self.on_output(clean)
                    # Only a running job reports progress; the twice-daily background check must not
                    # overwrite the last job's record (the Console reads it).
                    if clean and self.job_active and self.job.get("steps") is not None and time.time() - last_save > 1:
                        self.job["detail"] = clean[:200]
                        self.job_save()
                        last_save = time.time()
                p.wait()
            finally:
                killer.cancel()
            code = 124 if timed_out.is_set() else p.returncode
            logf.write(f"-> exit {code}\n")
        return code, "".join(out_lines)

    def on_output(self, line: str) -> None:
        """Each output line of a logged command (the updater window follows progress here)."""

    def hermes_version(self) -> str:
        code, out = self.run_logged([str(self.hermes_exe()), "--version"], 90)
        m = re.search(r"\bv?(\d+\.\d+\.\d+)\b", out)
        return f"v{m.group(1)}" if m else "unknown"

    def remove_new_untracked(self, ha: Path, keep: set[str]) -> None:
        """Delete untracked files a failed update left behind, keeping the ones that were there before."""
        try:
            now = git_in(ha, "ls-files", "--others", "--exclude-standard").splitlines()
        except (OSError, subprocess.SubprocessError):
            return
        dirs: set[Path] = set()
        for rel in now:
            if rel in keep:
                continue
            p = ha / rel
            try:
                p.unlink()
                dirs.add(p.parent)
            except OSError:
                pass
        for d in sorted(dirs, key=lambda x: len(x.parts), reverse=True):
            while d != ha and d.is_dir():
                leftovers = [c for c in d.iterdir() if c.name != "__pycache__"]
                if leftovers:
                    break
                shutil.rmtree(d, ignore_errors=True)  # only __pycache__ left: a stale package shell
                d = d.parent
        # Package folders the new version added whose files are gone hold only __pycache__,
        # which git can't see. Python treats them as namespace packages that break imports.
        skip = {".git", "venv", ".venv", "node_modules", "web", "website"}
        for root, subdirs, files in os.walk(ha):
            rp = Path(root)
            subdirs[:] = [s for s in subdirs if s not in skip and s != "__pycache__"]
            if len(rp.relative_to(ha).parts) > 3:
                subdirs[:] = []
            if rp != ha and not files and not subdirs and (rp / "__pycache__").is_dir():
                shutil.rmtree(rp, ignore_errors=True)

    def procs_matching(self, *needles: str) -> list[int]:
        ps = "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }"
        try:
            out = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True,
                                 errors="replace", timeout=60, creationflags=NO_WINDOW,
                                 stdin=subprocess.DEVNULL).stdout or ""
        except (OSError, subprocess.SubprocessError):
            return []
        pids = []
        for line in out.splitlines():
            pid, _, cl = line.partition("\t")
            if pid.strip().isdigit() and int(pid) != os.getpid() and all(n.lower() in cl.lower() for n in needles):
                pids.append(int(pid))
        return pids

    def stop_hermes(self, for_update: bool) -> bool:
        """Stop the gateway (and, before an update, anything else running from the Hermes venv)."""
        sc.free_port("gateway", self.gw_port)
        for pid in self.procs_matching("gateway", "run", "hermes"):
            for p in sc.child_tree(pid):
                sc.terminate(p)
        if for_update:
            for _ in range(3):
                code, out = self.run_logged([str(self.hermes_exe()), "update", "--list-venv-holders"], 120)
                try:
                    holders = json.loads(out[out.index("["):out.rindex("]") + 1])
                except ValueError:
                    holders = []
                if not holders:
                    break
                self.job["detail"] = f"Closing {len(holders)} program(s) that use Hermes"
                self.job_save()
                for h in holders:
                    pid = int(h.get("pid", 0)) if isinstance(h, dict) else 0
                    if pid and pid != os.getpid():
                        for p in sc.child_tree(pid):
                            sc.terminate(p)
                time.sleep(3)
        time.sleep(3)
        return not sc.listening(self.gw_port)

    def snapshot(self) -> Path:
        """Copy the state that can't be rebuilt (config, keys, chats, memories, skills) before touching Hermes."""
        home = self.hermes_home()
        dest = home / "backups" / f"agentic-os-{time.strftime('%Y%m%d-%H%M%S')}"
        for base in [home, *(p for p in (home / "profiles").glob("*") if p.is_dir())]:
            rel = base.relative_to(home)
            for name in ("config.yaml", ".env", "auth.json", "SOUL.md"):
                if (base / name).is_file():
                    (dest / rel).mkdir(parents=True, exist_ok=True)
                    shutil.copy2(base / name, dest / rel / name)
            for db in list(base.glob("*.db")) + list(base.glob("*.db-wal")):
                (dest / rel).mkdir(parents=True, exist_ok=True)
                try:
                    shutil.copy2(db, dest / rel / db.name)
                except OSError:
                    pass
            for d in ("memories", "skills"):
                if (base / d).is_dir():
                    shutil.copytree(base / d, dest / rel / d, dirs_exist_ok=True,
                                    ignore=shutil.ignore_patterns("node_modules", "__pycache__", ".git"))
        return dest

    def set_standalone(self) -> bool:
        """Newer Hermes refuses a per-profile gateway unless the profile opts in (its own suggested fix)."""
        cfg = profile_dir(self.profile) / "config.yaml"
        if self.profile == "default" or not cfg.exists():
            return False
        text = cfg.read_text(encoding="utf-8")
        if re.search(r"^\s+standalone:\s*true", text, re.M):
            return False
        shutil.copy2(cfg, cfg.with_name(f"config.yaml.bak-standalone-{time.strftime('%Y%m%d%H%M%S')}"))
        if re.search(r"^gateway:\s*$", text, re.M):
            text = re.sub(r"^gateway:\s*$", "gateway:\n  standalone: true", text, count=1, flags=re.M)
        else:
            text = text.rstrip("\n") + "\ngateway:\n  standalone: true\n"
        cfg.write_text(text, encoding="utf-8")
        log.info("set gateway.standalone: true in %s", cfg)
        return True

    def bring_up_hermes(self, ignore_hold: bool = False) -> bool:
        """Start the gateway and confirm it answers; applies the standalone fix once if newer Hermes needs it.
        ignore_hold: the updater starts Celeste itself while its hold keeps the watchdog's hands off."""
        if self.start_gateway(ignore_hold) and self.wait_gateway():
            return True
        if "won't run a separate gateway" in self.gateway_failure_reason() and self.set_standalone():
            self.step("Turning on this Hermes version's setting for Celeste's own gateway")
            time.sleep(2)
            return self.start_gateway(ignore_hold) and self.wait_gateway()
        return False

    def wait_gateway(self, seconds: int = 90) -> bool:
        deadline = time.time() + seconds
        while time.time() < deadline:
            if self.gateway_up():
                return True
            time.sleep(2)
        return False

    # -- jobs

    def check_hermes_update(self) -> dict:
        """Ask Hermes whether a newer version exists (changes nothing). Saved for Settings and the tray."""
        current = self.hermes_version()
        code, out = self.run_logged([str(self.hermes_exe()), "update", "--check"], 180)
        text = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", out)
        r: dict = {"at": time.time(), "current": current, "available": None, "behind": None, "latest": None,
                   "text": text[-2000:], "code": code}
        rel = re.search(r"Selected release available:\s*(\S+)\s+v(\d+\.\d+\.\d+)\s*\(([0-9a-f]{7,40})\)", text)
        if rel:
            r.update(available=True, channel=rel.group(1), latest=f"v{rel.group(2)}", release_sha=rel.group(3))
        elif re.search(r"up to date|already (on|at) the latest|no update|no newer release", text, re.I):
            r["available"] = False
        elif code == 0 and re.search(r"available|behind|new version|commits?", text, re.I):
            r["available"] = True
            behind = re.search(r"(\d[\d,]*)\s+(?:new\s+)?commits?\s+behind", text, re.I)
            r["behind"] = int(behind.group(1).replace(",", "")) if behind else None
            line = next((l for l in text.splitlines() if re.search(r"available|release", l, re.I)), "")
            latest = re.search(r"\bv(\d+\.\d+\.\d+)\b", line)
            r["latest"] = f"v{latest.group(1)}" if latest and f"v{latest.group(1)}" != current else None
        # Brand-new releases wait a few days (Settings > Update Celeste) so early bugs get found first.
        # "First seen" is when this machine first saw the release offered.
        try:
            seen = json.loads(UPDATE_CHECK.read_text(encoding="utf-8")).get("seen") or {}
        except (OSError, ValueError):
            seen = {}
        if r["available"]:
            key = r.get("latest") or r.get("release_sha") or f"behind-{r['behind']}"
            seen.setdefault(key, time.time())
            r["first_seen"] = seen[key]
            r["wait_until"] = seen[key] + float(updater_settings()["wait_days"]) * 86400
        r["seen"] = dict(sorted(seen.items(), key=lambda kv: kv[1])[-10:])
        try:
            UPDATE_CHECK.write_text(json.dumps({k: v for k, v in r.items() if k != "text"}), encoding="utf-8")
        except OSError:
            pass
        self.last_hermes_check = time.time()
        return r

    def auto_check_hermes(self) -> None:
        """Twice a day, quietly: tell the user once per new version that a Celeste update is ready."""
        try:
            r = self.check_hermes_update()
        except Exception:
            log.exception("update check failed")
            return
        if r["available"] and time.time() >= r.get("wait_until", 0):
            key = f"hermes-update:{r['latest'] or r['behind']}"
            tonight = updater_settings()["overnight"]
            self.toast(key, "Celeste update ready",
                       (f"{r['latest']} has been out a few days with no trouble. " if r["latest"] else "") +
                       ("It installs tonight while you're away." if tonight else
                        "Settings > Update Celeste installs it while she keeps working."))

    def maybe_install_overnight(self) -> None:
        """Settings > Update Celeste > Install overnight: start the updater in the night window when
        a release has waited out its days, nobody is mid-conversation, and we didn't already try today."""
        s = updater_settings()
        hour = time.localtime().tm_hour
        if not s["overnight"] or not (int(s["night_from"]) <= hour < int(s["night_to"])):
            return
        try:
            chk = json.loads(UPDATE_CHECK.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        now = time.time()
        if (not chk.get("available") or now < chk.get("wait_until", 0) or now - chk.get("at", 0) > 13 * 3600
                or now - float(s.get("last_auto_try", 0)) < 20 * 3600 or updater_running() or not self.gateway_idle()):
            return
        s["last_auto_try"] = now
        try:
            UPDATER_SETTINGS.write_text(json.dumps(s, indent=1), encoding="utf-8")
        except OSError:
            return
        log.info("overnight: installing %s", chk.get("latest") or "the waiting Celeste update")
        self.launch_updater(f"overnight-{int(now)}", ["--auto"])

    def job_check(self) -> None:
        self.step("Asking Hermes whether a newer version exists")
        r = self.check_hermes_update()
        current = r["current"]
        text = r["text"]
        self.job.update(current=current, available=r["available"], behind=r["behind"], latest=r["latest"])
        if r["available"] is False:
            self.finish("done", f"Celeste is up to date ({current}).")
        elif r["available"]:
            self.finish("done", f"An update is available for Celeste (now on {current})." +
                        (f" {r['latest']} is ready." if r["latest"] else "") +
                        (f" {r['behind']:,} changes since this version." if r["behind"] else "") +
                        " Use Update to install it.")
        else:
            self.job["available"] = None
            last = [l.strip() for l in text.splitlines() if l.strip()]
            self.finish("failed", "Couldn't tell whether an update is available.",
                        (last[-1][:200] if last else "No answer from Hermes.") + " Full output in hermes-update.log.")

    def job_restart(self) -> None:
        self.step("Stopping Celeste")
        self.stop_hermes(for_update=False)
        self.step("Starting Celeste")
        if self.bring_up_hermes():
            self.finish("done", "Celeste restarted and is answering.")
        else:
            self.finish("failed", "Celeste didn't come back after the restart.", self.gateway_failure_reason())

    def job_update(self) -> None:
        ha = self.hermes_home() / "hermes-agent"
        self.step("Checking the current version")
        old_version = self.hermes_version()
        self.job["from_version"] = old_version
        try:
            old_head = git_in(ha, "rev-parse", "HEAD").strip()
            patch = git_in(ha, "diff", "--binary", "HEAD")
            # Untracked files that belong to the old install: anything else after a failed
            # update is a half-written new file and can shadow old modules (utils/ vs utils.py).
            old_untracked = set(git_in(ha, "ls-files", "--others", "--exclude-standard").splitlines())
        except (OSError, subprocess.SubprocessError):
            old_head, patch, old_untracked = "", "", set()
        backup = self.hermes_home() / "backups" / f"agentic-os-pre-update-{time.strftime('%Y%m%d-%H%M%S')}"
        backup.mkdir(parents=True, exist_ok=True)
        (backup / "old-head.txt").write_text(old_head, encoding="utf-8")
        (backup / "local-changes.patch").write_text(patch, encoding="utf-8")

        self.step("Stopping Celeste so the update can replace her files")
        if not self.stop_hermes(for_update=True):
            self.step("Starting Celeste again")
            self.bring_up_hermes()
            self.finish("failed", "Couldn't stop Celeste cleanly, so nothing was changed.",
                        f"Something keeps port {self.gw_port} open. Restart the computer, then try again.")
            return

        self.step("Saving a safety copy of settings, chats and memories")
        snap = self.snapshot()
        self.job["backup"] = str(snap)

        self.step("Downloading and installing the update (several minutes)")
        code, out = self.run_logged([str(self.hermes_exe()), "update", "--yes", "--no-backup", "--no-gateway-restart"],
                                    60 * 60)  # a big jump rewrites ~25k files on Windows; give it room
        why = explain_update_failure(out, code)

        if code == 0:
            self.step("Starting the new Celeste")
            if self.bring_up_hermes():
                new_version = self.hermes_version()
                self.job["to_version"] = new_version
                same = new_version == old_version
                self.finish("done", "Celeste was already up to date and is running." if same
                            else f"Celeste updated to {new_version} and is answering.")
                return
            why = f"The update installed, but Celeste wouldn't start on it. {self.gateway_failure_reason()}"

        # Roll back to exactly what ran before.
        self.step("Putting the previous version back")
        self.stop_hermes(for_update=True)
        patch_note = ""
        if old_head:
            # A killed update leaves git's lock behind, and then every git command fails.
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
                    patch_note = f" Your own edits to Hermes didn't go back on cleanly; they're saved in {pf}."
        self.step("Starting Celeste on the previous version")
        if self.bring_up_hermes():
            self.finish("rolled_back", f"The update didn't work, so Celeste is back on {old_version}. {why}",
                        "Nothing was lost. Try again later; details are in hermes-update.log." + patch_note)
        else:
            self.finish("failed", f"The update didn't work and Celeste won't start on the previous version either. {why}",
                        f"Your data is safe in {snap}. Run `hermes update` in a terminal to see the full error.")

    # ---- watching

    def check_model(self) -> None:
        if self.job_active or self.gateway_starting:
            return  # Hermes is down on purpose or still booting; don't warn about the model
        h = get_json(self.url + "api/health?full=1", timeout=10)
        m = (h or {}).get("model") or {}
        state = m.get("state", "unknown")
        if state != self.status["model"]:
            self.status["model"] = state
            self.refresh_tray()
        if state in ("down", "degraded"):
            level = NIIF_ERROR if state == "down" else NIIF_WARNING
            title = "The model isn't answering" if state == "down" else "Running on the fallback model"
            fix = re.sub(r"`([^`]+)`", r"\1", m.get("fix") or "")
            self.toast(f"model:{m.get('summary')}", title, f"{m.get('summary', '')} {fix}".strip(), level)
        else:
            self.notified = {k for k in self.notified if not k.startswith("model:")}
        s = (h or {}).get("settings") or {}
        if s.get("state") == "damaged":
            self.toast(f"settings:{s.get('summary')}", "Celeste's settings need restoring",
                       f"{s.get('summary', '')} Open Dark Horse to put the last good copy back.", NIIF_ERROR)
        elif s:
            self.notified = {k for k in self.notified if not k.startswith("settings:")}

    def check_update(self) -> None:
        if self.building or self.swapping:
            return
        fp = fingerprint()
        h = self.console_health()
        stamp = ((h or {}).get("build") or {}).get("stamp") or {}
        if h and stamp.get("fingerprint") != fp["fingerprint"]:
            first = not self.update_ready
            self.update_ready = fp
            if first:  # one notice per pending update, not one per edit while the code keeps changing
                self.refresh_tray()
                self.toast("ready", "Dark Horse update available",
                           "The code changed since this build. Tray menu > Update now.")
        elif self.update_ready:
            self.update_ready = None
            self.refresh_tray()

    def tick(self, n: int) -> None:
        self.ensure_orb()
        if time.time() < self.paused_until or self.swapping:
            return
        # Console: a healthy server on the port counts, ours or not (manual restarts are adopted).
        if self.console_healthy():
            if self.status["console"] != "running":
                self.set_status("Console running.", console="running")
            self.console_fails = 0
            self.gave_up.discard("console")
        elif "console" in self.gave_up or (self.building and not self.served_slot):
            pass  # gave up (needs a manual restart), or the first build is still running
        else:
            died = self.console_proc is not None and self.console_proc.poll() is not None
            self.console_fails = FAILS_BEFORE_RESTART if died else self.console_fails + 1
            if self.console_fails >= FAILS_BEFORE_RESTART and "console" not in self.gave_up:
                self.restart_console("process exited" if died else "no answer for 30 seconds")
        hold = update_hold() if self.gateway_on else None
        if hold and not self.gateway_up():
            self.gateway_fails = 0
            if self.status["gateway"] != "updating":
                self.set_status(f"{hold}. Leaving Hermes alone until it finishes.", gateway="updating")
        elif self.gateway_on and not self.job_active and not self.gateway_starting:  # an Update/Restart Celeste job owns Hermes meanwhile
            if self.gateway_up():
                if self.status["gateway"] != "running":
                    self.set_status("Hermes running.", gateway="running")
                self.gateway_fails = 0
                self.gave_up.discard("gateway")
                self.gateway_retry_delay = 30.0
                self.gateway_retry_after = 0.0
            elif time.time() >= self.gateway_retry_after:
                self.gateway_fails += 1
                if self.gateway_fails >= FAILS_BEFORE_RESTART:
                    if self.hermes_updating():
                        self.gateway_fails = 0
                        if self.status["gateway"] != "updating":
                            self.set_status("Hermes is updating. Waiting for it to finish.", gateway="updating")
                    else:
                        self.gateway_fails = 0
                        self.gateway_starting = True
                        def retry_gateway():
                            try:
                                self.restart_gateway("no answer for 30 seconds")
                            finally:
                                self.gateway_starting = False
                                if not self.gateway_up():
                                    self.gateway_retry_after = time.time() + self.gateway_retry_delay
                                    self.gateway_retry_delay = min(self.gateway_retry_delay * 2, 900.0)
                        threading.Thread(target=retry_gateway, daemon=True).start()
        if n % 6 == 0:
            self.check_model()
        if n % 12 == 0:
            self.check_update()
        if (self.gateway_on and not self.job_active and n > 30
                and time.time() - self.last_hermes_check > HERMES_CHECK_EVERY_S):
            self.last_hermes_check = time.time()
            threading.Thread(target=self.auto_check_hermes, daemon=True).start()
        if self.gateway_on and not self.job_active and n % 30 == 15:
            threading.Thread(target=self.maybe_install_overnight, daemon=True).start()

    def supervise(self) -> None:
        try:
            if self.gateway_on:
                if self.gateway_up():
                    self.set_status("Hermes already running.", gateway="running")
                elif update_hold():
                    self.set_status(f"{update_hold()}. Leaving Hermes alone until it finishes.", gateway="updating")
                elif self.hermes_updating():
                    self.set_status("Hermes is updating. Waiting for it to finish.", gateway="updating")
                else:
                    self.start_gateway_async()
            self.ensure_console()
            self.ensure_orb()
            if not self.background and self.status["console"] == "running" \
                    and not find_app_window(include_hidden=True, port=self.port):
                self.open_window()
            self.check_model()
        except Exception:
            log.exception("startup failed")
            self.set_status("Startup failed. See app.log.", console="down")
        n = 0
        next_tick = time.time() + TICK_S
        while not self.stopping.is_set():
            try:
                cmd = self.cmds.get(timeout=2)  # short wait: Console buttons (requests/) should feel instant
            except queue.Empty:
                cmd = None
            try:
                self.heartbeat()
                self.poll_requests()
                if cmd:
                    self.handle(cmd)
                elif time.time() >= next_tick:
                    next_tick = time.time() + TICK_S
                    n += 1
                    self.tick(n)
            except Exception:
                log.exception("supervisor step failed (%s)", cmd or "tick")

    # ---- commands

    def command(self, cmd: str) -> None:
        """From the tray (UI thread): quick ones here, the rest on the supervisor thread."""
        if cmd == "open":
            threading.Thread(target=self.open_window, daemon=True).start()
        elif cmd == "logs":
            os.startfile(LOG_DIR)
        elif cmd in ("quit", "quit_all"):
            self.stopping.set()
            threading.Thread(target=self.shutdown, args=(cmd == "quit_all",), daemon=True).start()
        else:
            self.cmds.put(cmd)

    def handle(self, cmd: str) -> None:
        if cmd == "restart_console":
            self.gave_up.discard("console")
            self.restarts["console"].clear()
            self.restart_console("restart requested")
        elif cmd == "restart_gateway":
            self.start_job("restart", f"tray-{int(time.time())}")
        elif cmd == "update_hermes":
            self.start_job("update", f"tray-{int(time.time())}")
        elif cmd == "rebuild":
            threading.Thread(target=self.update, args=(fingerprint(), True), daemon=True).start()
        elif cmd == "pause":
            self.paused_until = 0 if time.time() < self.paused_until else time.time() + 3600
            self.set_status("Auto-restart paused for an hour." if self.paused_until else "Auto-restart back on.")
        elif cmd == "orb":
            on = not self.orb_prefs().get("enabled", True)
            if not self.orb_cmd({"cmd": "prefs", "prefs": {"enabled": on}}):
                self.ensure_orb()
            self.set_status("The orb is on: minimize Dark Horse to fold it in." if on else "The orb is off.")
        elif cmd == "autostart":
            set_autostart(not autostart_enabled())
            if self.gateway_on:
                sync_hermes_autostart()
            self.set_status("Starts with Windows." if autostart_enabled() else "Won't start with Windows.")

    def shutdown(self, everything: bool) -> None:
        log.info("quitting (everything=%s)", everything)
        self.stop_orb()
        self.stop_console()
        if everything:
            sc.free_port("gateway", self.gw_port)
        if self.tray:
            self.tray.close()

    def menu(self):
        s = self.status
        paused = time.time() < self.paused_until
        return [
            ("Open Dark Horse", "open", 0),
            ("-", None, 0),
            (f"Console: {s['console']}", None, 0),
            (f"Hermes: {s['gateway']}", None, 0),
            (f"Model: {s['model']}", None, 0),
            ("-", None, 0),
            ("Update now" + (" (new code)" if self.update_ready else ""), None if self.building else "rebuild", 0),
            ("Restart Console", "restart_console", 0),
            ("Restart Celeste (Hermes)", "restart_gateway" if self.gateway_on and not self.job_active else None, 0),
            ("Update Celeste (Hermes)", "update_hermes" if self.gateway_on and not self.job_active else None, 0),
            ("Celeste orb (Ctrl+Alt+C folds the OS in)", "orb", MF_CHECKED if self.orb_prefs().get("enabled", True) else 0),
            ("Pause auto-restart for an hour", "pause", MF_CHECKED if paused else 0),
            ("Start with Windows", "autostart", MF_CHECKED if autostart_enabled() else 0),
            ("Open logs", "logs", 0),
            ("-", None, 0),
            ("Quit (Hermes keeps running)", "quit", 0),
            ("Quit and stop Hermes", "quit_all", 0),
        ]

    def run(self) -> int:
        self.tray = Tray(tray_class(self.port), self.command, self.menu)
        self.set_status("Starting Dark Horse…")
        if not self.background and not self.console_healthy():
            # instant feedback while things start or build
            threading.Thread(target=self.open_window, daemon=True).start()
        threading.Thread(target=self.supervise, daemon=True).start()
        self.tray.run()
        self.stopping.set()
        log.info("tray closed; exiting")
        return 0


# --------------------------------------------------------------------------- autostart

def startup_link() -> Path:
    return (Path(os.environ["APPDATA"]) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"
            / "Dark Horse.lnk")


def old_startup_link() -> Path:
    """The Startup shortcut from before the rename to Dark Horse ("Dark Horses")."""
    return startup_link().with_name("Dark Horses.lnk")


def autostart_enabled() -> bool:
    return startup_link().exists() or old_startup_link().exists()


def migrate_autostart() -> None:
    """Swap a Startup shortcut from before the rename for one with the current name."""
    if old_startup_link().exists():
        set_autostart(True)


def hermes_startup_link() -> Path:
    return startup_link().with_name("Hermes Gateway.lnk")


def sync_hermes_autostart() -> None:
    """
    Exactly one thing starts Hermes at login. Dark Horse does it when it starts with Windows, so a
    separate Hermes shortcut would only race it with a second gateway; the shortcut is for when
    Dark Horse doesn't start with Windows.
    """
    link = hermes_startup_link()
    if autostart_enabled():
        if link.exists():
            link.unlink(missing_ok=True)
            log.info("removed the extra Hermes login shortcut: Dark Horse starts Hermes")
        return
    exe = profile_dir("default") / "hermes-agent" / "venv" / "Scripts" / "hermes.exe"
    if not exe.exists():
        log.warning("Hermes login startup not installed: %s not found", exe)
        return
    profile = os.environ.get("HERMES_PROFILE") or read_config().get("hermes_profile") or "default"
    args = ("" if profile == "default" else f'-p "{profile}" ') + "gateway run --accept-hooks"
    env = dict(os.environ, AOS_LNK=str(link), AOS_TARGET=str(exe), AOS_ARGS=args, AOS_DIR=str(profile_dir("default")))
    ps = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:AOS_LNK);"
          "$s.TargetPath=$env:AOS_TARGET;$s.Arguments=$env:AOS_ARGS;$s.WindowStyle=7;"
          "$s.WorkingDirectory=$env:AOS_DIR;$s.Description='Start Hermes gateway at login';$s.Save()")
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], env=env, capture_output=True,
                   creationflags=NO_WINDOW, timeout=30)
    if not link.exists():
        log.warning("Hermes login startup shortcut could not be created")


def configure_autostart() -> None:
    try:
        migrate_autostart()
        sync_hermes_autostart()
    except (OSError, subprocess.SubprocessError) as e:
        log.warning("couldn't configure login start: %s", e)


def set_autostart(on: bool) -> None:
    lnk = startup_link()
    if not on:
        lnk.unlink(missing_ok=True)
        old_startup_link().unlink(missing_ok=True)
        return
    pyw = Path(sys.executable).with_name("pythonw.exe")
    ps = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:AOS_LNK);$s.TargetPath=$env:AOS_TARGET;"
          "$s.Arguments=$env:AOS_ARGS;$s.WorkingDirectory=$env:AOS_DIR;$s.IconLocation=$env:AOS_ICON;"
          "$s.Description='Start Dark Horse in the tray';$s.Save()")
    env = dict(os.environ, AOS_LNK=str(lnk), AOS_TARGET=str(pyw if pyw.exists() else sys.executable),
               AOS_ARGS=f'"{Path(__file__).resolve()}" --background', AOS_DIR=str(REPO), AOS_ICON=f"{ICON},0")
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], env=env, capture_output=True,
                   creationflags=NO_WINDOW)
    if lnk.exists():  # the old-named one goes only once the new one is in place
        old_startup_link().unlink(missing_ok=True)


# --------------------------------------------------------------------------- entry

def updater_running() -> bool:
    k32 = ctypes.windll.kernel32
    k32.OpenMutexW.argtypes = [wt.DWORD, wt.BOOL, wt.LPCWSTR]
    k32.OpenMutexW.restype = wt.HANDLE
    h = k32.OpenMutexW(0x00100000, False, UPDATER_MUTEX)  # SYNCHRONIZE
    if h:
        k32.CloseHandle(h)
        return True
    return False


def tray_class(port: int) -> str:
    return f"AgenticOSTray-{port}"


def send_remote(port: int, cmd: str) -> bool:
    hwnd = user32.FindWindowW(tray_class(port), None)
    if not hwnd:
        return False
    user32.AllowSetForegroundWindow(-1)  # ASFW_ANY: let the running app focus its window
    user32.PostMessageW(hwnd, WM_REMOTE, REMOTE_CMDS.index(cmd), 0)
    return True


def print_status(port: int) -> None:
    h = get_json(f"http://127.0.0.1:{port}/api/health?full=1", timeout=10)
    fp = fingerprint()
    running = bool(user32.FindWindowW(tray_class(port), None))
    print(f"tray app      {'running' if running else 'not running'}")
    if not h:
        print(f"console       not answering on {port}")
    else:
        b = h.get("build") or {}
        st = b.get("stamp") or {}
        fresh = "current" if st.get("fingerprint") == fp["fingerprint"] else "STALE (code changed since build)"
        print(f"console       up on {port}, pid {h.get('pid')}, {b.get('dist_dir')} build {b.get('build_id')}, {fresh}")
        if "gateway" not in h:
            print("hermes        unknown (this Console build predates the health report)")
        g = h.get("gateway") or {}
        if g:
            print(f"hermes        {'running' if g.get('running') else 'NOT running'}")
        m = h.get("model") or {}
        if m:
            print(f"model         {m.get('state')}: {m.get('summary')}")
        if m.get("fix"):
            print(f"              fix: {m['fix']}")
    print(f"source        {fp.get('commit')}{' + local changes' if fp.get('dirty') else ''} ({fp['fingerprint']})")
    for s in SLOTS:
        st = slot_stamp(s)
        print(f"slot {s:12} {'empty' if st is None else (st.get('commit') or '?') + (' current' if st.get('fingerprint') == fp['fingerprint'] else '')}")
    print(f"logs          {LOG_DIR}")


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    cfg = read_config()
    port = int(cfg.get("port") or 18443)
    if "--port" in args:
        i = args.index("--port")
        port = int(args[i + 1])
        del args[i:i + 2]
    gateway = "--no-gateway" not in args
    background = "--background" in args
    action = next((a for a in args if not a.startswith("--")), "open")
    setup_logging()

    if action == "status":
        print_status(port)
        return 0
    if action in ("rebuild", "restart"):
        if send_remote(port, "rebuild" if action == "rebuild" else "restart_console"):
            print(f"Asked the running app to {action}. Progress: {LOG_DIR / 'app.log'}")
            return 0
        if action == "restart":
            sc.free_port("console", port)
        action = "open"
        background = True
    if action == "stop":
        if send_remote(port, "quit_all" if "--all" in args else "quit"):
            print("Asked the running app to quit.")
        else:
            sc.free_port("console", port)
            if "--all" in args:
                sc.free_port("gateway", 8642)
        return 0

    # While the updater runs, Dark Horse stays closed: show the updater instead of starting.
    if updater_running():
        hwnd = user32.FindWindowW(None, "Dark Horse Updater") or user32.FindWindowW(None, "Dark Horses Updater")
        if hwnd:
            focus_window(hwnd)
        log.info("updater is running; not starting")
        return 0

    # Single instance per port: a second launch hands over to the running one and exits.
    def hand_over() -> bool:
        if background:
            return bool(user32.FindWindowW(tray_class(port), None))
        return send_remote(port, "open")

    _mutex = aw.claim_instance(port, hand_over)  # held until this process exits
    if not _mutex:
        log.info("already running on %s; handed over", port)
        return 0
    if gateway and port == int(cfg.get("port") or 18443):  # a side-port test never touches the login shortcuts
        threading.Thread(target=configure_autostart, daemon=True).start()
    log.info("==== Dark Horse app starting (port %s, gateway %s, background %s)", port, gateway, background)
    return App(port, gateway, background).run()


if __name__ == "__main__":
    sys.exit(main())
