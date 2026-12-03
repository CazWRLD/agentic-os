#!/usr/bin/env python3
"""
The Celeste orb: Agentic OS shrunk to a small, always-on-top ring you can drag anywhere.

Minimize the Agentic OS window (or press Ctrl+Alt+C) and it folds into the orb: the
window leaves the taskbar and the orb floats over every other app with the assistant's
status, a quick ask box and the mic. Click the orb to get the full OS back.

How it works (Windows only, standard library only):

  * The orb is the Console's /orb page in its own Edge/Chrome app window (same browser
    profile as the main window, so the mic, voice and chat thread carry over). This
    process strips its title bar, cuts it to a circle or a rounded card with a window
    region, keeps it topmost and out of the taskbar and Alt+Tab, and fades it with a
    layered-window alpha.
  * A watcher loop follows the main app window (a Chromium window whose title ends in
    "Agentic OS"): minimized or closed means the orb shows, restored means it hides.
  * The page talks to this process through the Console (/api/orb), which forwards to a
    small HTTP server here on 127.0.0.1 (token protected). The page long-polls for state,
    so hotkeys and mode changes reach it at once.
  * Drag and click are read from the real mouse here (the page only says "pressed"), so a
    drag never fires a click and moving the window is smooth.

Preferences (position, size, resting opacity, ghost mode, ...) live in
~/.hermes/agentic-os/orb.json. The desktop app (scripts/agentic_os.py) starts and stops
this process; it also runs on its own: python scripts/orb.py [--port 18443].

Hotkeys:  Ctrl+Alt+C   fold the OS into the orb / bring it back
          Ctrl+Alt+Space  open the orb's ask box from anywhere
          Ctrl+Alt+G   ghost mode (the orb lets clicks pass through)
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import json
import logging
import logging.handlers
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

APP_DIR = Path.home() / ".hermes" / "agentic-os"
LOG_DIR = APP_DIR / "logs"
PREFS_FILE = APP_DIR / "orb.json"
TOKEN_FILE = APP_DIR / "token"
DETACHED = 0x00000008 | 0x00000200

DEFAULT_PREFS = {
    "enabled": True,
    "size": "m",              # s | m | l
    "opacity": 0.92,          # resting opacity; full on hover
    "ghost": False,           # click-through, faint
    "always": False,          # keep the orb up while the OS window is open too
    "hide_taskbar": True,     # the folded OS leaves the taskbar
    "show_when_closed": True,  # orb stays up when the OS window is closed
    "peek": True,             # show what the assistant says beside the orb
    "snap": True,             # snap to screen edges after a drag
    "fullscreen_hide": True,  # step aside for full-screen apps and video
    "x": None, "y": None,     # orb top-left, physical pixels
}
SIZES = {"s": 104, "m": 132, "l": 168}  # CSS px

log = logging.getLogger("agentic-os-orb")

# --------------------------------------------------------------------------- win32

user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32")
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

try:  # physical pixels everywhere (per-monitor v2)
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception:
    pass

LRESULT = ctypes.c_ssize_t
WNDENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("style", wt.UINT), ("lpfnWndProc", WNDPROC), ("cbClsExtra", ctypes.c_int),
                ("cbWndExtra", ctypes.c_int), ("hInstance", wt.HINSTANCE), ("hIcon", wt.HICON),
                ("hCursor", wt.HANDLE), ("hbrBackground", wt.HBRUSH), ("lpszMenuName", wt.LPCWSTR),
                ("lpszClassName", wt.LPCWSTR), ("hIconSm", wt.HICON)]


class MONITORINFO(ctypes.Structure):
    _fields_ = [("cbSize", wt.DWORD), ("rcMonitor", wt.RECT), ("rcWork", wt.RECT), ("dwFlags", wt.DWORD)]


class WINDOWPLACEMENT(ctypes.Structure):
    _fields_ = [("length", wt.UINT), ("flags", wt.UINT), ("showCmd", wt.UINT), ("ptMinPosition", wt.POINT),
                ("ptMaxPosition", wt.POINT), ("rcNormalPosition", wt.RECT)]


user32.EnumWindows.argtypes = [WNDENUMPROC, wt.LPARAM]
user32.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
user32.GetClassNameW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
for fn in ("IsWindowVisible", "IsIconic", "IsWindow", "SetForegroundWindow", "BringWindowToTop"):
    getattr(user32, fn).argtypes = [wt.HWND]
user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
user32.GetForegroundWindow.restype = wt.HWND
user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
user32.GetClientRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
user32.ClientToScreen.argtypes = [wt.HWND, ctypes.POINTER(wt.POINT)]
user32.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT]
user32.GetWindowLongPtrW.argtypes = [wt.HWND, ctypes.c_int]
user32.GetWindowLongPtrW.restype = ctypes.c_ssize_t
user32.SetWindowLongPtrW.argtypes = [wt.HWND, ctypes.c_int, ctypes.c_ssize_t]
user32.SetWindowLongPtrW.restype = ctypes.c_ssize_t
user32.SetLayeredWindowAttributes.argtypes = [wt.HWND, wt.DWORD, ctypes.c_ubyte, wt.DWORD]
user32.SetWindowRgn.argtypes = [wt.HWND, wt.HANDLE, wt.BOOL]
user32.GetCursorPos.argtypes = [ctypes.POINTER(wt.POINT)]
user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
user32.GetAsyncKeyState.restype = ctypes.c_short
user32.MonitorFromPoint.argtypes = [wt.POINT, wt.DWORD]
user32.MonitorFromPoint.restype = wt.HANDLE
user32.MonitorFromWindow.argtypes = [wt.HWND, wt.DWORD]
user32.MonitorFromWindow.restype = wt.HANDLE
user32.GetMonitorInfoW.argtypes = [wt.HANDLE, ctypes.POINTER(MONITORINFO)]
user32.SetWindowPlacement.argtypes = [wt.HWND, ctypes.POINTER(WINDOWPLACEMENT)]
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.FindWindowW.argtypes = [wt.LPCWSTR, wt.LPCWSTR]
user32.FindWindowW.restype = wt.HWND
user32.RegisterHotKey.argtypes = [wt.HWND, ctypes.c_int, wt.UINT, wt.UINT]
user32.UnregisterHotKey.argtypes = [wt.HWND, ctypes.c_int]
user32.DefWindowProcW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.DefWindowProcW.restype = LRESULT
user32.RegisterClassExW.argtypes = [ctypes.POINTER(WNDCLASSEXW)]
user32.CreateWindowExW.argtypes = [wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD, ctypes.c_int, ctypes.c_int,
                                   ctypes.c_int, ctypes.c_int, wt.HWND, wt.HMENU, wt.HINSTANCE, wt.LPVOID]
user32.CreateWindowExW.restype = wt.HWND
user32.GetMessageW.argtypes = [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT]
user32.TranslateMessage.argtypes = [ctypes.POINTER(wt.MSG)]
user32.DispatchMessageW.argtypes = [ctypes.POINTER(wt.MSG)]
user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]
user32.keybd_event.argtypes = [ctypes.c_ubyte, ctypes.c_ubyte, wt.DWORD, ctypes.c_size_t]
user32.GetSystemMetrics.argtypes = [ctypes.c_int]
gdi32.CreateEllipticRgn.argtypes = [ctypes.c_int] * 4
gdi32.CreateEllipticRgn.restype = wt.HANDLE
gdi32.CreateRoundRectRgn.argtypes = [ctypes.c_int] * 6
gdi32.CreateRoundRectRgn.restype = wt.HANDLE
kernel32.GetModuleHandleW.restype = wt.HMODULE
kernel32.CreateMutexW.argtypes = [wt.LPVOID, wt.BOOL, wt.LPCWSTR]
kernel32.CreateMutexW.restype = wt.HANDLE

GWL_STYLE, GWL_EXSTYLE = -16, -20
WS_CAPTION, WS_THICKFRAME, WS_MINIMIZEBOX, WS_MAXIMIZEBOX, WS_SYSMENU, WS_MAXIMIZE = (
    0x00C00000, 0x00040000, 0x00020000, 0x00010000, 0x00080000, 0x01000000)
WS_EX_TOOLWINDOW, WS_EX_APPWINDOW, WS_EX_LAYERED, WS_EX_TRANSPARENT, WS_EX_TOPMOST = (
    0x80, 0x40000, 0x80000, 0x20, 0x8)
HWND_TOPMOST = wt.HWND(-1)
SWP_NOSIZE, SWP_NOMOVE, SWP_NOZORDER, SWP_NOACTIVATE, SWP_FRAMECHANGED, SWP_SHOWWINDOW = (
    0x1, 0x2, 0x4, 0x10, 0x20, 0x40)
SW_HIDE, SW_SHOWNORMAL, SW_MINIMIZE, SW_RESTORE, SW_SHOW, SW_SHOWNOACTIVATE = 0, 1, 6, 9, 5, 4
LWA_ALPHA = 2
WM_CLOSE, WM_DESTROY, WM_HOTKEY, WM_APP = 0x0010, 0x0002, 0x0312, 0x8000
WM_REMOTE = WM_APP + 2  # the tray's "remote command" message; wParam 0 = open
MOD_ALT, MOD_CONTROL, MOD_NOREPEAT = 0x1, 0x2, 0x4000
VK_SPACE, VK_C, VK_G, VK_LBUTTON, VK_RBUTTON, VK_MENU = 0x20, 0x43, 0x47, 0x01, 0x02, 0x12
MONITOR_DEFAULTTONEAREST = 2
SM_SWAPBUTTON = 23
VK_A = 0x41
# Each action tries its keys in order and keeps the first one no other app holds.
HOTKEYS = {"toggle": [(MOD_CONTROL | MOD_ALT, VK_C, "Ctrl+Alt+C")],
           "ask": [(MOD_CONTROL | MOD_ALT, VK_SPACE, "Ctrl+Alt+Space"), (MOD_CONTROL | MOD_ALT, VK_A, "Ctrl+Alt+A")],
           "ghost": [(MOD_CONTROL | MOD_ALT, VK_G, "Ctrl+Alt+G")]}


def title_of(hwnd) -> str:
    b = ctypes.create_unicode_buffer(300)
    user32.GetWindowTextW(hwnd, b, 300)
    return b.value


def class_of(hwnd) -> str:
    b = ctypes.create_unicode_buffer(64)
    user32.GetClassNameW(hwnd, b, 64)
    return b.value


def chromium_windows(match) -> list[int]:
    found: list[int] = []

    def cb(hwnd, _):
        if class_of(hwnd) == "Chrome_WidgetWin_1" and match(title_of(hwnd)):
            found.append(hwnd)
        return True

    user32.EnumWindows(WNDENUMPROC(cb), 0)
    return found


def rect_of(hwnd) -> wt.RECT:
    r = wt.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(r))
    return r


def work_area(x: int, y: int) -> tuple[int, int, int, int]:
    mi = MONITORINFO()
    mi.cbSize = ctypes.sizeof(MONITORINFO)
    user32.GetMonitorInfoW(user32.MonitorFromPoint(wt.POINT(int(x), int(y)), MONITOR_DEFAULTTONEAREST), ctypes.byref(mi))
    w = mi.rcWork
    return w.left, w.top, w.right, w.bottom


def cursor() -> tuple[int, int]:
    p = wt.POINT()
    user32.GetCursorPos(ctypes.byref(p))
    return p.x, p.y


def mouse_down() -> bool:
    vk = VK_RBUTTON if user32.GetSystemMetrics(SM_SWAPBUTTON) else VK_LBUTTON
    return bool(user32.GetAsyncKeyState(vk) & 0x8000)


def force_foreground(hwnd) -> None:
    """Windows only lets the foreground process hand focus over; a synthetic Alt tap counts as input."""
    user32.keybd_event(VK_MENU, 0, 0, 0)
    user32.keybd_event(VK_MENU, 0, 2, 0)
    user32.SetForegroundWindow(hwnd)
    user32.BringWindowToTop(hwnd)


def is_fullscreen(hwnd) -> bool:
    if not hwnd or class_of(hwnd) in ("Progman", "WorkerW", "Shell_TrayWnd"):
        return False
    r = rect_of(hwnd)
    mi = MONITORINFO()
    mi.cbSize = ctypes.sizeof(MONITORINFO)
    user32.GetMonitorInfoW(user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), ctypes.byref(mi))
    m = mi.rcMonitor
    return r.left <= m.left and r.top <= m.top and r.right >= m.right and r.bottom >= m.bottom


def browser_exe() -> str | None:
    roots = [os.environ.get(k, "") for k in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
    for r in roots:
        for p in (("Microsoft", "Edge", "Application", "msedge.exe"), ("Google", "Chrome", "Application", "chrome.exe")):
            exe = os.path.join(r, *p) if r else ""
            if exe and os.path.exists(exe):
                return exe
    return None


# --------------------------------------------------------------------------- the orb

class Orb:
    def __init__(self, port: int, app_title: str):
        self.port = port
        self.console = f"http://127.0.0.1:{port}/"
        self.app_title = app_title
        self.token = TOKEN_FILE.read_text(encoding="utf8").strip() if TOKEN_FILE.exists() else ""
        self.prefs = dict(DEFAULT_PREFS)
        try:
            self.prefs.update(json.loads(PREFS_FILE.read_text(encoding="utf8")))
        except Exception:
            pass
        self.lock = threading.RLock()
        self.changed = threading.Condition(self.lock)
        self.seq = 1
        self.stop = threading.Event()
        # orb window
        self.hwnd: int | None = None
        self.nonce = ""
        self.launched = 0.0
        self.last_seen = 0.0           # last request from the page (heartbeat)
        self.metrics: dict | None = None  # viewport in physical px, as the page measures it
        self.cap = (0, 0)              # viewport origin inside the window
        self.extra = (0, 0)            # window size beyond the viewport
        self.mode = "orb"              # orb | peek | card
        self.box = (0, 0)              # content size for the mode, CSS px
        self.side = {"x": "left", "y": "top"}
        self.shown = False
        self.alpha = 0
        self.dragging = False
        self.focus_ask = 0             # bumps when Ctrl+Alt+Space asks the page to focus the ask box
        # main app window
        self.app: int | None = None
        self.app_hidden = False        # we took it off the taskbar
        self.dismissed = False         # the person hid the orb; stays down until the OS is folded again
        self.app_was_open = False
        self.console_ok = False
        self.health_at = 0.0
        self.keys: dict[str, str] = {}  # action -> the key combo we got
        self.before: set[int] = set()   # browser windows that existed before we opened the orb

    # ---- prefs / state

    def save_prefs(self) -> None:
        try:
            PREFS_FILE.write_text(json.dumps(self.prefs, indent=1), encoding="utf8")
        except Exception:
            log.exception("saving prefs")

    def bump(self) -> None:
        with self.changed:
            self.seq += 1
            self.changed.notify_all()

    def app_state(self) -> str:
        if not self.app:
            return "closed"
        return "orb" if (self.app_hidden or user32.IsIconic(self.app)) else "open"

    def state(self) -> dict:
        with self.lock:
            return {"seq": self.seq, "mode": self.mode, "side": self.side, "prefs": self.prefs,
                    "app": self.app_state(), "visible": self.shown, "focus_ask": self.focus_ask,
                    "sizes": SIZES, "keys": self.keys}

    def dpr(self) -> float:
        return (self.metrics or {}).get("dpr") or 1.0

    def orb_px(self) -> int:
        return round(SIZES.get(self.prefs.get("size"), SIZES["m"]) * self.dpr())

    # ---- main app window

    def find_app(self) -> int | None:
        if self.app and user32.IsWindow(self.app) and title_of(self.app).rstrip().endswith(self.app_title):
            return self.app
        wins = chromium_windows(lambda t: t.rstrip().endswith(self.app_title))
        visible = [h for h in wins if user32.IsWindowVisible(h)]
        return (visible or wins or [None])[0]

    def restore_app(self, path: str | None = None) -> None:
        app = self.find_app()
        with self.lock:
            self.dismissed = False
            self.set_mode("orb")
        if app:
            if not user32.IsWindowVisible(app):
                user32.ShowWindow(app, SW_SHOW)
            if user32.IsIconic(app):
                user32.ShowWindow(app, SW_RESTORE)
            force_foreground(app)
            self.app_hidden = False
            self.app = app
            log.info("restored the app window")
        else:
            self.open_app(path)
        self.hide_orb()
        self.bump()

    def open_app(self, path: str | None) -> None:
        tray = user32.FindWindowW(f"AgenticOSTray-{self.port}", None)
        if tray and not path:
            user32.PostMessageW(tray, WM_REMOTE, 0, 0)  # the tray opens the window (or its splash)
            return
        exe = browser_exe()
        if exe:
            subprocess.Popen([exe, f"--app={self.console}{(path or '').lstrip('/')}", "--window-size=1440,900"],
                             creationflags=DETACHED)

    def fold_app(self) -> None:
        """Fold the OS into the orb."""
        app = self.find_app()
        with self.lock:
            self.dismissed = False
        if app and user32.IsWindowVisible(app) and not user32.IsIconic(app):
            user32.ShowWindow(app, SW_MINIMIZE)
        self.bump()

    # ---- orb window

    def launch(self) -> None:
        exe = browser_exe()
        if not exe:
            return
        self.nonce = secrets.token_hex(4)
        self.hwnd = None
        self.metrics = None
        self.shown = False
        self.launched = time.time()
        self.last_seen = 0.0
        url = f"{self.console}orb?n={self.nonce}"
        log.info("opening the orb window: %s", url)
        self.before = set(chromium_windows(lambda t: True))
        # On screen where the orb goes: a browser window opened off screen never loads its page.
        ax, ay = self.anchor()
        subprocess.Popen([exe, f"--app={url}", "--window-size=200,200", f"--window-position={ax},{ay}"],
                         creationflags=DETACHED)

    def adopt(self) -> None:
        """Find the freshly opened orb window and turn it into a borderless, invisible tool window."""
        # Before its page loads the window is titled after the URL ("127.0.0.1_/orb"), after it "orb <nonce>".
        wins = [h for h in chromium_windows(lambda t: self.nonce in t or t.rstrip().endswith("/orb"))
                if h not in self.before or self.nonce in title_of(h)]
        if not wins:
            return
        h = wins[0]
        ex = user32.GetWindowLongPtrW(h, GWL_EXSTYLE)
        user32.SetWindowLongPtrW(h, GWL_EXSTYLE, (ex | WS_EX_LAYERED | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW)
        user32.SetLayeredWindowAttributes(h, 0, 0, LWA_ALPHA)
        st = user32.GetWindowLongPtrW(h, GWL_STYLE)
        user32.SetWindowLongPtrW(h, GWL_STYLE, st & ~(WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_MAXIMIZE))
        wp = WINDOWPLACEMENT()
        wp.length = ctypes.sizeof(WINDOWPLACEMENT)
        wp.showCmd = SW_SHOWNOACTIVATE
        r = rect_of(h)
        wp.rcNormalPosition = wt.RECT(r.left, r.top, r.left + 200, r.top + 200)
        user32.SetWindowPlacement(h, ctypes.byref(wp))
        user32.SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED)
        self.hwnd = h
        self.alpha = 0
        log.info("orb window adopted (%s)", h)

    def alive(self) -> bool:
        return bool(self.hwnd and user32.IsWindow(self.hwnd))

    def close_orb(self) -> None:
        if self.alive():
            user32.PostMessageW(self.hwnd, WM_CLOSE, 0, 0)
        self.hwnd = None
        self.shown = False

    def measure(self, m: dict) -> None:
        """The page reports its viewport (physical px); work out where it sits inside the window."""
        if not self.alive():
            return
        w = rect_of(self.hwnd)
        cr = wt.RECT()
        user32.GetClientRect(self.hwnd, ctypes.byref(cr))
        pt = wt.POINT(0, 0)
        user32.ClientToScreen(self.hwnd, ctypes.byref(pt))
        vw, vh = int(m["vw"]), int(m["vh"])
        ox = pt.x - w.left
        oy = pt.y - w.top + max(0, cr.bottom - vh)
        cap = (ox, oy)
        extra = (max(0, (w.right - w.left) - vw), max(0, (w.bottom - w.top) - vh))
        first = self.metrics is None
        changed = cap != self.cap or extra != self.extra or (self.metrics or {}).get("dpr") != m.get("dpr")
        self.metrics, self.cap, self.extra = m, cap, extra
        if first or changed:
            self.place()

    def anchor(self) -> tuple[int, int]:
        s = self.orb_px()
        x, y = self.prefs.get("x"), self.prefs.get("y")
        if x is None or y is None:
            l, t, r, b = work_area(0, 0)
            x, y = r - s - round(24 * self.dpr()), b - s - round(24 * self.dpr())
        # keep it on a screen that exists
        l, t, r, b = work_area(x + s // 2, y + s // 2)
        x = min(max(x, l), r - s)
        y = min(max(y, t), b - s)
        return int(x), int(y)

    def set_mode(self, mode: str, w: int = 0, h: int = 0) -> None:
        self.mode = mode
        self.box = (w, h)
        self.place()

    def content_px(self) -> tuple[int, int]:
        s = self.orb_px()
        if self.mode == "orb" or not self.box[0]:
            return s, s
        d = self.dpr()
        return max(s, round(self.box[0] * d)), max(s, round(self.box[1] * d))

    def content_origin(self) -> tuple[int, int]:
        """Top-left of the visible content: the orb stays put and the card grows toward open screen."""
        ax, ay = self.anchor()
        s = self.orb_px()
        cw, ch = self.content_px()
        l, t, r, b = work_area(ax + s // 2, ay + s // 2)
        sx = "left" if ax + cw <= r else "right"
        sy = "top" if ay + ch <= b else "bottom"
        x = ax if sx == "left" else ax + s - cw
        y = ay if sy == "top" else ay + s - ch
        self.side = {"x": sx, "y": sy}
        return max(l, x), max(t, y)

    def place(self) -> None:
        if not self.alive() or self.metrics is None:
            return
        cw, ch = self.content_px()
        x, y = self.content_origin()
        ox, oy = self.cap
        ww, wh = ox + cw + max(0, self.extra[0] - ox), oy + ch + max(0, self.extra[1] - oy)
        user32.SetWindowPos(self.hwnd, HWND_TOPMOST, x - ox, y - oy, ww, wh, SWP_NOACTIVATE)
        if self.mode == "orb":
            rgn = gdi32.CreateEllipticRgn(ox, oy, ox + cw + 1, oy + ch + 1)
        else:
            rad = round((ch if self.mode == "peek" else 22 * self.dpr() * 2))
            rgn = gdi32.CreateRoundRectRgn(ox, oy, ox + cw + 1, oy + ch + 1, rad, rad)
        user32.SetWindowRgn(self.hwnd, rgn, True)  # the window owns the region from here

    def show_orb(self) -> None:
        if not self.alive() or self.metrics is None or self.shown:
            return
        self.place()
        user32.ShowWindow(self.hwnd, SW_SHOWNOACTIVATE)
        user32.SetWindowPos(self.hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
        self.shown = True
        self.bump()

    def hide_orb(self) -> None:
        if self.alive() and self.shown:
            user32.ShowWindow(self.hwnd, SW_HIDE)
            self.alpha = 0
            user32.SetLayeredWindowAttributes(self.hwnd, 0, 0, LWA_ALPHA)
        self.shown = False
        if self.mode != "orb":
            self.mode = "orb"
        self.bump()

    def set_ghost(self, on: bool) -> None:
        self.prefs["ghost"] = on
        self.save_prefs()
        if self.alive():
            ex = user32.GetWindowLongPtrW(self.hwnd, GWL_EXSTYLE)
            ex = (ex | WS_EX_TRANSPARENT) if on else (ex & ~WS_EX_TRANSPARENT)
            user32.SetWindowLongPtrW(self.hwnd, GWL_EXSTYLE, ex)
        if on and self.mode != "orb":
            self.set_mode("orb")
        self.bump()

    def hovering(self) -> bool:
        if not self.shown or not self.alive():
            return False
        x, y = cursor()
        cx, cy = self.content_origin()
        cw, ch = self.content_px()
        return cx <= x < cx + cw and cy <= y < cy + ch

    def fade(self) -> bool:
        """Step the window alpha toward where it should be; True while still moving."""
        if not self.shown or not self.alive():
            return False
        if self.prefs.get("ghost"):
            target = 90
        elif self.dragging or self.mode != "orb" or self.hovering():
            target = 255
        else:
            target = round(255 * min(1.0, max(0.25, float(self.prefs.get("opacity") or 0.92))))
        if self.alpha == target:
            return False
        step = 40 if target > self.alpha else 14
        self.alpha = min(target, self.alpha + step) if target > self.alpha else max(target, self.alpha - step)
        user32.SetLayeredWindowAttributes(self.hwnd, 0, self.alpha, LWA_ALPHA)
        return self.alpha != target

    # ---- drag / click (read from the real mouse)

    def press(self, click: str) -> None:
        if self.dragging or not self.alive():
            return
        threading.Thread(target=self._track, args=(click,), daemon=True).start()

    def _track(self, click: str) -> None:
        x0, y0 = cursor()
        r = rect_of(self.hwnd)
        wx, wy = r.left, r.top
        moved = False
        self.dragging = True
        try:
            while mouse_down() and not self.stop.is_set():
                x, y = cursor()
                if not moved and abs(x - x0) + abs(y - y0) > 4:
                    moved = True
                if moved:
                    user32.SetWindowPos(self.hwnd, None, wx + x - x0, wy + y - y0, 0, 0,
                                        SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE)
                time.sleep(0.008)
            if moved:
                self.drop()
        finally:
            self.dragging = False
        if not moved and click == "restore":
            self.restore_app()

    def drop(self) -> None:
        """A drag ended: the orb's new spot, snapped to a nearby screen edge, remembered."""
        r = rect_of(self.hwnd)
        ox, oy = self.cap
        cx, cy = r.left + ox, r.top + oy
        cw, ch = self.content_px()
        s = self.orb_px()
        # where the orb itself is inside the content
        ax = cx if self.side["x"] == "left" else cx + cw - s
        ay = cy if self.side["y"] == "top" else cy + ch - s
        l, t, rr, b = work_area(ax + s // 2, ay + s // 2)
        if self.prefs.get("snap", True) and self.mode == "orb":
            near, gap = round(28 * self.dpr()), round(10 * self.dpr())
            tx = l + gap if ax - l < near else rr - s - gap if rr - (ax + s) < near else ax
            ty = t + gap if ay - t < near else b - s - gap if b - (ay + s) < near else ay
            if (tx, ty) != (ax, ay):
                for i in range(1, 7):  # a short ease into the edge
                    k = 1 - (1 - i / 6) ** 3
                    user32.SetWindowPos(self.hwnd, None, round(ax + (tx - ax) * k) - ox, round(ay + (ty - ay) * k) - oy,
                                        0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE)
                    time.sleep(0.012)
                ax, ay = tx, ty
        self.prefs["x"], self.prefs["y"] = int(ax), int(ay)
        self.save_prefs()
        self.place()
        self.bump()

    # ---- hotkeys

    def hotkey(self, what: str) -> None:
        log.info("hotkey: %s", what)
        if what == "ghost":
            self.set_ghost(not self.prefs.get("ghost"))
        elif what == "toggle":
            app = self.find_app()
            if app and user32.IsWindowVisible(app) and not user32.IsIconic(app):
                self.fold_app()
            else:
                self.restore_app()
        elif what == "ask":
            with self.lock:
                self.dismissed = False
                if self.prefs.get("ghost"):
                    self.set_ghost(False)
                self.focus_ask += 1
            self.ensure(force=True)
            if self.alive() and self.metrics is not None:
                self.show_orb()
                force_foreground(self.hwnd)
            self.bump()

    def hotkey_loop(self) -> None:
        hinst = kernel32.GetModuleHandleW(None)
        ids: dict[int, str] = {}

        def wndproc(hwnd, msg, wparam, lparam):
            if msg == WM_HOTKEY and wparam in ids:
                threading.Thread(target=self.hotkey, args=(ids[wparam],), daemon=True).start()
                return 0
            if msg == WM_CLOSE:
                self.stop.set()
                user32.DestroyWindow(hwnd)
                return 0
            if msg == WM_DESTROY:
                user32.PostQuitMessage(0)
                return 0
            return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

        self._wndproc = WNDPROC(wndproc)
        cls = WNDCLASSEXW()
        cls.cbSize = ctypes.sizeof(WNDCLASSEXW)
        cls.lpfnWndProc = self._wndproc
        cls.hInstance = hinst
        cls.lpszClassName = f"AgenticOSOrb-{self.port}"
        user32.RegisterClassExW(ctypes.byref(cls))
        hwnd = user32.CreateWindowExW(0, cls.lpszClassName, "Agentic OS orb", 0, 0, 0, 0, 0, None, None, hinst, None)
        for i, (action, keys) in enumerate(HOTKEYS.items(), start=1):
            for mods, vk, label in keys:
                if user32.RegisterHotKey(hwnd, i, mods | MOD_NOREPEAT, vk):
                    ids[i] = action
                    self.keys[action] = label
                    break
                log.warning("%s is taken by another app", label)
        self.bump()
        msg = wt.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))
        self.stop.set()

    # ---- watcher

    def console_healthy(self) -> bool:
        if time.time() - self.health_at < 5:
            return self.console_ok
        self.health_at = time.time()
        try:
            with urllib.request.urlopen(self.console + "api/health", timeout=3) as r:
                self.console_ok = json.loads(r.read()).get("name") == "agentic-os-console"
        except Exception:
            self.console_ok = False
        return self.console_ok

    def want_visible(self) -> bool:
        if not self.prefs.get("enabled", True) or self.dismissed:
            return False
        if self.prefs.get("fullscreen_hide", True):
            fg = user32.GetForegroundWindow()
            if fg and fg not in (self.hwnd, self.app) and is_fullscreen(fg):
                return False
        st = self.app_state()
        if st == "orb":
            return True
        if st == "closed":
            return bool(self.prefs.get("show_when_closed", True))
        return bool(self.prefs.get("always"))

    def ensure(self, force: bool = False) -> None:
        """Keep an orb window around (even while hidden, so it pops up instantly)."""
        if self.alive():
            # A page that stopped checking in (Console restarted under it, crashed tab): open a fresh one.
            if self.metrics is not None and time.time() - self.last_seen > 45 and self.console_healthy():
                log.info("orb page went quiet; reopening it")
                self.close_orb()
            return
        if self.nonce and not self.hwnd and time.time() - self.launched < 40:
            self.adopt()
            return
        if (force or self.prefs.get("enabled", True)) and self.console_healthy():
            if time.time() - self.launched > 45:
                self.launch()

    def watch_app(self) -> None:
        app = self.find_app()
        if app != self.app:
            self.app = app
            self.app_hidden = bool(app and not user32.IsWindowVisible(app))
            self.bump()
        if not app:
            if self.app_was_open:
                self.app_was_open = False
                self.dismissed = False
                self.bump()
            return
        visible = user32.IsWindowVisible(app)
        iconic = user32.IsIconic(app)
        if visible and not iconic:
            if not self.app_was_open or self.app_hidden:
                self.app_hidden = False
                self.app_was_open = True
                self.dismissed = False
                self.bump()
            return
        if visible and iconic:
            if self.app_was_open:
                self.app_was_open = False
                self.dismissed = False
                self.bump()
            if self.prefs.get("hide_taskbar", True) and self.prefs.get("enabled", True):
                user32.ShowWindow(app, SW_HIDE)
                self.app_hidden = True
                self.bump()

    def run(self) -> int:
        threading.Thread(target=self.hotkey_loop, daemon=True).start()
        threading.Thread(target=self.serve, daemon=True).start()
        log.info("orb controller up for %s (app title ends with %r)", self.console, self.app_title)
        for h in chromium_windows(lambda t: bool(re.fullmatch(r"orb [0-9a-f]{8}", t.strip()))):
            user32.PostMessageW(h, WM_CLOSE, 0, 0)  # orbs left by an earlier run
        n = 0
        try:
            while not self.stop.is_set():
                n += 1
                try:
                    with self.lock:
                        self.watch_app()
                        self.ensure()
                        if self.want_visible():
                            self.show_orb()
                        elif self.shown and not self.dragging:
                            self.hide_orb()
                        if self.shown and n % 20 == 0:  # someone else may have claimed topmost
                            user32.SetWindowPos(self.hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
                    busy = self.fade()
                except Exception:
                    log.exception("orb tick failed")
                    busy = False
                self.stop.wait(0.016 if busy or self.dragging else 0.1)
        finally:
            self.cleanup()
        return 0

    def cleanup(self) -> None:
        """Never leave the OS window hidden behind a vanished orb."""
        try:
            app = self.find_app()
            if app and not user32.IsWindowVisible(app):
                user32.ShowWindow(app, SW_SHOWNOACTIVATE)
                user32.ShowWindow(app, SW_MINIMIZE)
        except Exception:
            pass
        self.close_orb()
        try:
            (APP_DIR / f"orb-{self.port}.json").unlink(missing_ok=True)
        except Exception:
            pass
        log.info("orb controller stopped")

    # ---- http (the page, through the Console's /api/orb)

    def command(self, body: dict) -> dict:
        cmd = body.get("cmd")
        with self.lock:
            if cmd == "press":
                self.press(body.get("click") or "none")
            elif cmd == "layout":
                mode = body.get("mode") or "orb"
                if mode != "orb" and self.prefs.get("ghost"):
                    return self.state()
                self.set_mode(mode, int(body.get("w") or 0), int(body.get("h") or 0))
                if mode == "card" and body.get("focus") and self.alive():
                    force_foreground(self.hwnd)
                self.bump()
            elif cmd == "restore":
                threading.Thread(target=self.restore_app, args=(body.get("path"),), daemon=True).start()
            elif cmd == "fold":
                threading.Thread(target=self.fold_app, daemon=True).start()
            elif cmd == "dismiss":
                self.dismissed = True
                self.hide_orb()
            elif cmd == "prefs":
                patch = {k: v for k, v in (body.get("prefs") or {}).items() if k in DEFAULT_PREFS and k not in ("x", "y")}
                if "ghost" in patch:
                    self.set_ghost(bool(patch.pop("ghost")))
                old_size = self.prefs.get("size")
                self.prefs.update(patch)
                if self.prefs.get("size") not in SIZES:
                    self.prefs["size"] = "m"
                if self.prefs["size"] != old_size and self.prefs.get("x") is not None:
                    # grow/shrink around the orb's centre
                    d = (SIZES[old_size if old_size in SIZES else "m"] - SIZES[self.prefs["size"]]) * self.dpr() / 2
                    self.prefs["x"], self.prefs["y"] = round(self.prefs["x"] + d), round(self.prefs["y"] + d)
                self.save_prefs()
                if self.app_hidden and self.app and not (self.prefs.get("hide_taskbar", True) and self.prefs.get("enabled", True)):
                    user32.ShowWindow(self.app, SW_SHOWNOACTIVATE)
                    self.app_hidden = False
                self.place()
                self.bump()
            return self.state()

    def serve(self) -> None:
        orb = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _ok(self) -> bool:
                if self.headers.get("x-aos-token") != orb.token or not orb.token:
                    self.send_response(401)
                    self.end_headers()
                    return False
                return True

            def _json(self, data: dict) -> None:
                b = json.dumps(data).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def do_GET(self):
                if not self._ok():
                    return
                q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
                if q.get("n") == orb.nonce:
                    orb.last_seen = time.time()
                    if q.get("vw") and q.get("vh"):
                        try:
                            m = {"vw": float(q["vw"]), "vh": float(q["vh"]), "dpr": float(q.get("dpr") or 1)}
                            with orb.lock:
                                orb.measure(m)
                        except Exception:
                            log.exception("bad metrics")
                wait = int(q.get("wait") or 0)
                with orb.changed:
                    if wait and wait == orb.seq:
                        orb.changed.wait(timeout=20)
                self._json(orb.state())

            def do_POST(self):
                if not self._ok():
                    return
                try:
                    body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
                except Exception:
                    body = {}
                self._json(orb.command(body))

        srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        srv.daemon_threads = True
        (APP_DIR / f"orb-{self.port}.json").write_text(json.dumps({"port": srv.server_address[1], "pid": os.getpid()}), encoding="utf8")
        srv.serve_forever()


def stop_running(port: int) -> bool:
    hwnd = user32.FindWindowW(f"AgenticOSOrb-{port}", None)
    if hwnd:
        user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
    return bool(hwnd)


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    port, title = 18443, "Agentic OS"
    if "--port" in args:
        port = int(args[args.index("--port") + 1])
    if "--app-title" in args:
        title = args[args.index("--app-title") + 1]
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    h = logging.handlers.RotatingFileHandler(LOG_DIR / f"orb-{port}.log", maxBytes=512_000, backupCount=2, encoding="utf8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(h)
    log.setLevel(logging.INFO)
    if "stop" in args:
        return 0 if stop_running(port) else 1
    mutex = kernel32.CreateMutexW(None, False, f"Local\\AgenticOS-Orb-{port}")  # noqa: F841  held until exit
    if ctypes.get_last_error() == 183:
        log.info("orb already running for %s", port)
        return 0
    return Orb(port, title).run()


if __name__ == "__main__":
    sys.exit(main())
