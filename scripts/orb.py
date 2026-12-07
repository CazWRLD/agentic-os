#!/usr/bin/env python3
"""
The Celeste orb: Dark Horse shrunk to a small, always-on-top ring you can drag anywhere.

Minimize the Dark Horse window (or press Ctrl+Alt+C) and it folds into the orb: the
window leaves the taskbar and the orb floats over every other app with the assistant's
status, a quick ask box and the mic. Click the orb to get the full OS back.

How it works (Windows only, standard library only):

  * The orb itself (and the note that slides out beside it) is a native layered window
    painted with GDI+ (scripts/orb_paint.py): real per-pixel transparency, anti-aliased
    edges and glow, topmost, out of the taskbar and Alt+Tab, never steals focus.
    Click: back to the OS. Drag: move (snaps to edges). Right-click: the card.
    Scroll: size. Middle-click: talk. Hover shows mic and ask buttons.
  * The card is the Console's /orb page in its own Edge/Chrome app window (same browser
    profile as the main window, so the mic, voice and chat thread carry over), stripped
    of its frame, cut to a rounded card and shown only while it is open.
  * A watcher loop follows the main app window (a Chromium window whose title ends in
    "Dark Horse"): minimized or closed means the orb shows, restored means it hides.
  * The page talks to this process through the Console (/api/orb), which forwards to a
    small HTTP server here on 127.0.0.1 (token protected). The page long-polls for state,
    so hotkeys and mode changes reach it at once.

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
import math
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
SIZES = {"s": 112, "m": 140, "l": 180}  # orb diameter, CSS px
CARD = (340, 470)  # the ask card, CSS px
CARD_WAIT_S = 240  # how long a card window may take to load its page before it is replaced

log = logging.getLogger("agentic-os-orb")

# --------------------------------------------------------------------------- win32

user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32")
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

try:  # physical pixels everywhere (per-monitor v2)
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception:
    pass

# Older app names: a window opened before a rename still ends in one of these.
OLD_TITLES = ("Dark Horses", "Agentic OS")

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

import app_window as aw  # noqa: E402  (same folder; one OS window per port)
import orb_paint as paint  # noqa: E402  (same folder; GDI+ drawing)

shcore = ctypes.WinDLL("shcore")
shcore.GetDpiForMonitor.argtypes = [wt.HANDLE, ctypes.c_int, ctypes.POINTER(wt.UINT), ctypes.POINTER(wt.UINT)]
user32.SetCapture.argtypes = [wt.HWND]
user32.SetTimer.argtypes = [wt.HWND, ctypes.c_size_t, wt.UINT, ctypes.c_void_p]
user32.PostQuitMessage.argtypes = [ctypes.c_int]
user32.DestroyWindow.argtypes = [wt.HWND]
user32.LoadCursorW.argtypes = [wt.HINSTANCE, ctypes.c_void_p]
user32.LoadCursorW.restype = wt.HANDLE
user32.SetCursor.argtypes = [wt.HANDLE]


class TRACKMOUSEEVENT(ctypes.Structure):
    _fields_ = [("cbSize", wt.DWORD), ("dwFlags", wt.DWORD), ("hwndTrack", wt.HWND), ("dwHoverTime", wt.DWORD)]


user32.TrackMouseEvent.argtypes = [ctypes.POINTER(TRACKMOUSEEVENT)]
WM_MOUSEMOVE, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_RBUTTONUP, WM_MBUTTONUP = 0x0200, 0x0201, 0x0202, 0x0205, 0x0208
WM_MOUSEWHEEL, WM_MOUSELEAVE, WM_TIMER, WM_SETCURSOR, WM_MOUSEACTIVATE, WM_CAPTURECHANGED = 0x020A, 0x02A3, 0x0113, 0x0020, 0x0021, 0x0215
WS_EX_NOACTIVATE, WS_POPUP = 0x08000000, 0x80000000
MA_NOACTIVATE = 3
TME_LEAVE = 2
IDC_HAND = 32649

THEMES = ["#34d399", "#a78bfa", "#84cc16", "#38bdf8"]  # lib/brain-prefs BRAIN_THEMES
PEEK_W = 300      # CSS px of the slide-out note
PEEK_S = 9.0      # seconds a note stays out
FRAME_MS = 33


def theme_for_model(model: str) -> str:
    m = (model or "").lower()
    if "fable" in m:
        return THEMES[1]
    if "grok" in m or "gemini" in m:
        return THEMES[2]
    if "sonnet" in m or "haiku" in m or "gpt" in m:
        return THEMES[3]
    return THEMES[0]


def ease(p: float) -> float:
    p = max(0.0, min(1.0, p))
    return 1 - (1 - p) ** 3


def ease_io(p: float) -> float:
    p = max(0.0, min(1.0, p))
    return 4 * p ** 3 if p < 0.5 else 1 - (-2 * p + 2) ** 3 / 2


FOLD_HOLD = 0.26   # the OS shrinks into its ring this long before the window goes
FLY_S = 0.55       # the ring flies between the OS and its resting spot


class Orb:
    """
    Two windows. The face (orb + slide-out note) is our own layered window painted with
    GDI+: real transparency, smooth edges, no browser. The card (status, tasks, ask box,
    mic, settings) is the Console's /orb page in an Edge/Chrome app window, cut to a
    rounded card and shown only while it is open.
    """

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
        if self.prefs.get("size") not in SIZES:
            self.prefs["size"] = "m"
        self.lock = threading.RLock()
        self.changed = threading.Condition(self.lock)
        self.seq = 1
        self.stop = threading.Event()
        self.keys: dict[str, str] = {}
        # card window (browser)
        self.hwnd: int | None = None
        self.nonce = ""
        self.launched = 0.0
        self.swept = 0.0
        self.last_seen = 0.0
        self.metrics: dict | None = None
        self.cap = (0, 0)
        self.extra = (0, 0)
        self.before: set[int] | None = None   # browser windows open before the launch being waited for
        self.cards: set[int] = set()          # windows that launch produced, while their page isn't loaded
        self.old_nonces: set[str] = set()     # cards given up on; closed when they turn up
        self.card_alpha = 0
        self.card_shown = False
        self.focus_ask = 0
        self.mic = 0
        # face window (native)
        self.face: int | None = None
        self.canvas: paint.Canvas | None = None
        self.face_alpha = 0
        self.face_on = False         # painted and on screen
        self.hover = False
        self.press_at: tuple[int, int] | None = None
        self.press_anchor: tuple[int, int] | None = None
        self.dragging = False
        self.snap_from: tuple[int, int] | None = None
        self.snap_to: tuple[int, int] | None = None
        self.snap_t = 0.0
        self.t0 = time.time()
        self.peek: dict | None = None
        self.peek_p = 0.0            # 0 folded .. 1 out
        self.unread = False
        # what the assistant is doing
        self.mode = "orb"            # orb | card
        self.side = {"x": "left", "y": "top"}
        self.shown = False           # the orb (face or card) should be up
        self.agent = self.read_agent()
        self.accent = THEMES[0]
        self.page_status: dict = {}
        self.live: dict = {}
        self.runs: list[dict] = []
        self.runs_at = 0.0
        self.last_said: str | None = None
        self.last_heard: str | None = None
        self.run_status: dict[str, str] | None = None
        # main app window
        self.app: int | None = None
        self.app_hidden = False
        self.extras: dict[int, float] = {}   # second OS windows asked to close, and when
        self.dismissed = False
        self.app_was_open = False
        self.console_ok = False
        self.health_at = 0.0
        # the in-OS ring <-> floating orb flight
        self.fly: dict | None = None
        self.ring: tuple[float, float, float] | None = None   # in-OS ring on screen: centre x, y, diameter
        self.fold_seq = 0
        self.unfold_seq = 0
        self.unfold_ring: dict | None = None
        self.bridge_seen = 0.0
        self.folding = 0.0
        self.win_fade: dict | None = None   # the OS window's own fade in/out around a flight
        self.land_t = 0.0                    # when the orb last landed at its spot (ripple)

    # ---- prefs / state

    @staticmethod
    def read_agent() -> str:
        try:
            return json.loads((APP_DIR / "config.json").read_text(encoding="utf8")).get("agent_name") or "Celeste"
        except Exception:
            return "Celeste"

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
                    "app": self.app_state(), "visible": self.shown, "focus_ask": self.focus_ask, "mic": self.mic,
                    "sizes": SIZES, "keys": self.keys, "fold_seq": self.fold_seq, "unfold_seq": self.unfold_seq}

    # ---- geometry (physical pixels)

    def dpr(self) -> float:
        ax, ay = self.prefs.get("x"), self.prefs.get("y")
        pt = wt.POINT(int(ax or 0) + 40, int(ay or 0) + 40)
        x, y = wt.UINT(96), wt.UINT(96)
        try:
            shcore.GetDpiForMonitor(user32.MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST), 0, ctypes.byref(x), ctypes.byref(y))
        except Exception:
            pass
        return x.value / 96.0

    def orb_px(self) -> int:
        return round(SIZES[self.prefs.get("size", "m")] * self.dpr())

    def pad(self) -> int:
        return round(self.orb_px() * 0.14)

    def geom(self) -> tuple[int, int, int]:
        """Top-left and diameter of the orb as drawn right now (mid-flight or at rest)."""
        f = self.fly
        if not f:
            ax, ay = self.anchor()
            return ax, ay, self.orb_px()
        rest = self.anchor()
        s_rest = self.orb_px()
        rc = (rest[0] + s_rest / 2, rest[1] + s_rest / 2, s_rest)
        a = f["a"] or rc
        b = f["b"] or rc
        k = ease_io((time.time() - f["t0"] - f["hold"]) / f["dur"])
        cx, cy = a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k
        # a gentle arc rather than a straight line
        dx, dy = b[0] - a[0], b[1] - a[1]
        bow = math.sin(math.pi * k) * 0.12
        cx, cy = cx - dy * bow, cy + dx * bow
        sz = a[2] + (b[2] - a[2]) * k
        return round(cx - sz / 2), round(cy - sz / 2), max(8, round(sz))

    def anchor(self) -> tuple[int, int]:
        """Top-left of the orb itself (without its glow)."""
        s = self.orb_px()
        x, y = self.prefs.get("x"), self.prefs.get("y")
        if x is None or y is None:
            l, t, r, b = work_area(0, 0)
            m = round(28 * self.dpr())
            x, y = r - s - m, b - s - m
        l, t, r, b = work_area(x + s // 2, y + s // 2)
        x = min(max(x, l), r - s)
        y = min(max(y, t), b - s)
        return int(x), int(y)

    def card_px(self) -> tuple[int, int]:
        d = (self.metrics or {}).get("dpr") or self.dpr()
        return round(CARD[0] * d), round(CARD[1] * d)

    def card_origin(self) -> tuple[int, int]:
        """The card opens from the orb toward open screen, its corner where the orb sits."""
        ax, ay = self.anchor()
        s = self.orb_px()
        cw, ch = self.card_px()
        l, t, r, b = work_area(ax + s // 2, ay + s // 2)
        sx = "left" if ax + cw <= r else "right"
        sy = "top" if ay + ch <= b else "bottom"
        x = ax if sx == "left" else ax + s - cw
        y = ay if sy == "top" else ay + s - ch
        self.side = {"x": sx, "y": sy}
        return max(l, min(x, r - cw)), max(t, min(y, b - ch))

    def peek_left(self) -> bool:
        """The note slides out toward the side with more room."""
        ax, ay = self.anchor()
        s = self.orb_px()
        l, t, r, b = work_area(ax + s // 2, ay + s // 2)
        return (ax + s / 2 - l) > (r - ax - s / 2)

    # ---- main app window

    def is_app_title(self, t: str) -> bool:
        """The OS window: its title ends in the app's name ("Dark Horse"), or an old one ("Dark Horses",
        "Agentic OS") while a window from before a rename is still open."""
        return t.rstrip().endswith(self.app_titles())

    def app_titles(self) -> tuple[str, ...]:
        return (self.app_title, *(OLD_TITLES if self.app_title == "Dark Horse" else ()))

    def find_app(self) -> int | None:
        if self.app and aw.is_app_window(self.app, self.port, self.app_titles()):
            return self.app
        return aw.find(self.port, titles=self.app_titles())

    def app_rect(self, app: int) -> tuple[float, float, float, float]:
        wp = WINDOWPLACEMENT()
        wp.length = ctypes.sizeof(WINDOWPLACEMENT)
        if user32.IsIconic(app) and user32.GetWindowPlacement(app, ctypes.byref(wp)):
            r = wp.rcNormalPosition
        else:
            r = rect_of(app)
        return r.left, r.top, r.right, r.bottom

    def restore_app(self, path: str | None = None) -> None:
        app = self.find_app()
        with self.lock:
            self.dismissed = False
            self.unread = False
            self.peek = None
            hidden = bool(app and (not user32.IsWindowVisible(app) or user32.IsIconic(app)))
            if hidden and self.face_on and self.face_alpha > 0 and not self.fly and self.mode == "orb":
                # Fly into the OS: the orb travels to where the in-OS ring sits, then the OS grows out of it.
                l, t, r, b = self.app_rect(app)
                target = self.ring if self.ring and l <= self.ring[0] <= r and t <= self.ring[1] <= b \
                    else ((l + r) / 2, (t + b) / 2, self.orb_px() * 1.2)
                self.unfold_seq += 1
                self.peek, self.peek_p = None, 0.0
                self.fly = {"a": None, "b": target, "t0": time.time(), "hold": 0.0, "dur": FLY_S * 0.85,
                            "done": lambda: self.show_app(app, fade=True), "start": None}
                self.close_card()
                self.bump()
                return
        self.show_app(app, path)

    def fade_window(self, hwnd: int, a: int, b: int, dur: float, end=None) -> None:
        """Fade a top-level window (the OS) with layered alpha; the style is removed again at full opacity."""
        try:
            ex = user32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
            if not ex & WS_EX_LAYERED:
                user32.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | WS_EX_LAYERED)
                self.win_fade_added = True
            user32.SetLayeredWindowAttributes(hwnd, 0, a, LWA_ALPHA)
        except Exception:
            log.exception("fade start")
        self.win_fade = {"hwnd": hwnd, "a": a, "b": b, "t0": time.time(), "dur": dur, "end": end}

    def unlayer(self, hwnd: int) -> None:
        if getattr(self, "win_fade_added", False):
            ex = user32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
            user32.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex & ~WS_EX_LAYERED)
            self.win_fade_added = False

    def tick_fade(self) -> None:
        f = self.win_fade
        if not f:
            return
        k = min(1.0, (time.time() - f["t0"]) / f["dur"])
        a = round(f["a"] + (f["b"] - f["a"]) * (ease(k) if f["b"] > f["a"] else k * k))
        if user32.IsWindow(f["hwnd"]):
            user32.SetLayeredWindowAttributes(f["hwnd"], 0, a, LWA_ALPHA)
        if k >= 1:
            self.win_fade = None
            if f["b"] >= 255 and user32.IsWindow(f["hwnd"]):
                self.unlayer(f["hwnd"])
            if f.get("end"):
                f["end"]()

    def show_app(self, app: int | None, path: str | None = None, fade: bool = False) -> None:
        if app and not user32.IsWindow(app):
            app = self.find_app()
        if app:
            if fade and not user32.IsIconic(app):
                self.fade_window(app, 0, 255, 0.32)
            if not user32.IsWindowVisible(app):
                user32.ShowWindow(app, SW_SHOW)
            if user32.IsIconic(app):
                user32.ShowWindow(app, SW_RESTORE)
            force_foreground(app)
            self.app_hidden = False
            self.app = app
            self.app_was_open = True
            log.info("restored the app window")
        else:
            self.open_app(path)
        self.close_card()
        self.bump()

    def open_app(self, path: str | None) -> None:
        tray = user32.FindWindowW(f"AgenticOSTray-{self.port}", None)
        if tray and not path:
            user32.PostMessageW(tray, WM_REMOTE, 0, 0)
            return
        exe = browser_exe()
        if not exe:
            return

        def launch() -> bool:
            subprocess.Popen([exe, f"--app={self.console}{(path or '').lstrip('/')}", "--window-size=1440,900"],
                             creationflags=DETACHED)
            return True

        # Off the orb's threads: it waits for the window to appear.
        threading.Thread(target=aw.open_or_focus, args=(self.port, launch), daemon=True).start()

    def fold_app(self) -> None:
        """Hotkey, tray or old button: let the OS page play its fold (it answers with fold_from_page),
        or fold straight away when no page is listening."""
        app = self.find_app()
        with self.lock:
            self.dismissed = False
            if not (app and user32.IsWindowVisible(app) and not user32.IsIconic(app)) or self.fly:
                return
            if time.time() - self.bridge_seen < 30:
                self.fold_seq += 1
                self.folding = time.time()
                self.bump()
            else:
                self.fold_now(app, None)
                return
        time.sleep(0.7)
        with self.lock:
            if self.folding and not self.fly and user32.IsWindowVisible(app) and not user32.IsIconic(app):
                log.info("the OS page did not answer the fold; folding without it")
                self.fold_now(app, None)

    def fold_from_page(self, ring: dict | None) -> None:
        app = self.find_app()
        with self.lock:
            self.dismissed = False
            if not (app and user32.IsWindowVisible(app) and not user32.IsIconic(app)) or self.fly:
                return
            pos = None
            try:
                if ring:
                    d = float(ring.get("dpr") or 1)
                    pt = wt.POINT(0, 0)
                    user32.ClientToScreen(app, ctypes.byref(pt))
                    cr = wt.RECT()
                    user32.GetClientRect(app, ctypes.byref(cr))
                    top = max(0, cr.bottom - round(float(ring["vh"]) * d))   # the browser's own caption bar
                    pos = (pt.x + float(ring["cx"]) * d, pt.y + top + float(ring["cy"]) * d, float(ring["size"]) * d)
            except Exception:
                log.exception("bad ring position")
            self.fold_now(app, pos, hold=FOLD_HOLD)

    def fold_now(self, app: int, pos: tuple[float, float, float] | None, hold: float = 0.0) -> None:
        """The orb appears where the OS's ring is (or the window's middle), the window goes, the orb flies home."""
        self.folding = 0.0
        if pos:
            self.ring = pos
        else:
            l, t, r, b = self.app_rect(app)
            pos = ((l + r) / 2, (t + b) / 2, self.orb_px() * 1.2)

        def hide() -> None:
            if self.prefs.get("hide_taskbar", True) and self.prefs.get("enabled", True):
                user32.ShowWindow(app, SW_HIDE)
                self.app_hidden = True
            else:
                user32.ShowWindow(app, SW_MINIMIZE)
            self.win_fade = None
            self.unlayer(app)
            user32.SetLayeredWindowAttributes(app, 0, 255, LWA_ALPHA)
            self.app_was_open = False
            self.bump()

        if not self.prefs.get("enabled", True) or self.face is None:
            hide()
            return
        self.mode = "orb"
        self.peek, self.peek_p = None, 0.0
        self.shown = True
        self.face_alpha = 255
        self.fly = {"a": pos, "b": None, "t0": time.time(), "hold": hold, "dur": FLY_S, "start": hide, "done": None}
        if hold and self.prefs.get("hide_taskbar", True):
            self.fade_window(app, 255, 0, hold)
        if not hold:
            hide()
            self.fly["start"] = None
        self.bump()

    # ---- card window (the Console's /orb page)

    def launch(self) -> None:
        exe = browser_exe()
        if not exe:
            return
        self.close_strays(unloaded=True)
        if self.nonce:
            self.old_nonces.add(self.nonce)
        self.nonce = secrets.token_hex(4)
        self.hwnd = None
        self.metrics = None
        self.card_shown = False
        self.launched = time.time()
        self.last_seen = 0.0
        url = f"{self.console}orb?n={self.nonce}"
        log.info("opening the card window: %s", url)
        if self.before is None:
            self.before = set(chromium_windows(lambda t: True))
        # On screen: a browser window opened off screen never loads its page. It is made invisible as soon as it appears.
        ax, ay = self.anchor()
        subprocess.Popen([exe, f"--app={url}", "--window-size=200,200", f"--window-position={ax},{ay}"],
                         creationflags=DETACHED)

    def pending(self) -> list[int]:
        """Card windows this controller opened whose page hasn't loaded yet (Edge titles them 127.0.0.1_/orb).
        Once seen, a window is remembered: on an error page its title loses the /orb."""
        if self.before is None:
            return []
        self.cards.update(h for h in chromium_windows(lambda t: t.strip().startswith("127.0.0.1") and "/orb" in t)
                          if h not in self.before)
        self.cards = {h for h in self.cards if user32.IsWindow(h)}
        return [h for h in self.cards if h != self.hwnd and not title_of(h).startswith("orb ")]

    def close_strays(self, unloaded: bool = False) -> None:
        """Close cards from launches this controller gave up on, so a slow Console never leaves a pile of them."""
        stray = chromium_windows(lambda t: t.strip().startswith("orb ") and t.strip()[4:] in self.old_nonces)
        for h in stray + (self.pending() if unloaded else []):
            if h != self.hwnd:
                log.info("closing a stray card window (%s)", h)
                user32.PostMessageW(h, WM_CLOSE, 0, 0)

    def adopt(self) -> None:
        # Only once its page has loaded and titled it "orb <nonce>": a bare "127.0.0.1_/orb" title could be
        # another controller's card (a preview beside the live app) and must never be taken.
        wins = [h for h in chromium_windows(lambda t: self.nonce in t)]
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
        self.close_strays(unloaded=True)
        self.before = None
        self.cards.clear()
        self.card_alpha = 0
        log.info("card window adopted (%s)", h)

    def alive(self) -> bool:
        return bool(self.hwnd and user32.IsWindow(self.hwnd))

    def close_card_window(self) -> None:
        if self.alive():
            user32.PostMessageW(self.hwnd, WM_CLOSE, 0, 0)
        self.hwnd = None
        self.card_shown = False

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
        cap = (pt.x - w.left, pt.y - w.top + max(0, cr.bottom - vh))
        extra = (max(0, (w.right - w.left) - vw), max(0, (w.bottom - w.top) - vh))
        first = self.metrics is None
        changed = cap != self.cap or extra != self.extra or (self.metrics or {}).get("dpr") != m.get("dpr")
        self.metrics, self.cap, self.extra = m, cap, extra
        if first:
            # park it, invisible, until the card is opened
            user32.ShowWindow(self.hwnd, SW_HIDE)
        if changed and self.card_shown:
            self.place_card()

    def place_card(self) -> None:
        if not self.alive() or self.metrics is None:
            return
        cw, ch = self.card_px()
        x, y = self.card_origin()
        ox, oy = self.cap
        ww, wh = ox + cw + max(0, self.extra[0] - ox), oy + ch + max(0, self.extra[1] - oy)
        user32.SetWindowPos(self.hwnd, HWND_TOPMOST, x - ox, y - oy, ww, wh, SWP_NOACTIVATE)
        rad = round(18 * self.metrics.get("dpr", 1) * 2)
        user32.SetWindowRgn(self.hwnd, gdi32.CreateRoundRectRgn(ox, oy, ox + cw + 1, oy + ch + 1, rad, rad), True)

    def open_card(self, focus: bool = False, mic: bool = False) -> None:
        with self.lock:
            if self.prefs.get("ghost"):
                self.set_ghost(False)
            self.dismissed = False
            self.unread = False
            self.peek = None
            self.peek_p = 0.0
            self.mode = "card"
            if focus:
                self.focus_ask += 1
            if mic:
                self.mic += 1
            self.ensure(force=True)
            if self.alive() and self.metrics is not None:
                self.place_card()
                user32.ShowWindow(self.hwnd, SW_SHOWNOACTIVATE)
                user32.SetWindowPos(self.hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
                self.card_shown = True
                force_foreground(self.hwnd)
        self.bump()

    def close_card(self) -> None:
        with self.lock:
            self.mode = "orb"
            if self.alive() and self.card_shown:
                user32.ShowWindow(self.hwnd, SW_HIDE)
                user32.SetLayeredWindowAttributes(self.hwnd, 0, 0, LWA_ALPHA)
            self.card_alpha = 0
            self.card_shown = False
        self.bump()

    # ---- the face (native orb)

    def face_wndproc(self, hwnd, msg, wparam, lparam):
        try:
            if msg == WM_MOUSEACTIVATE:
                return MA_NOACTIVATE
            if msg == WM_SETCURSOR:
                user32.SetCursor(user32.LoadCursorW(None, ctypes.c_void_p(IDC_HAND)))
                return 1
            if msg == WM_MOUSEMOVE:
                if not self.hover:
                    self.hover = True
                    tme = TRACKMOUSEEVENT(ctypes.sizeof(TRACKMOUSEEVENT), TME_LEAVE, hwnd, 0)
                    user32.TrackMouseEvent(ctypes.byref(tme))
                if self.press_at:
                    x, y = cursor()
                    dx, dy = x - self.press_at[0], y - self.press_at[1]
                    if not self.dragging and abs(dx) + abs(dy) > round(5 * self.dpr()):
                        self.dragging = True
                        self.peek = None
                        self.peek_p = 0.0
                    if self.dragging:
                        self.prefs["x"], self.prefs["y"] = self.press_anchor[0] + dx, self.press_anchor[1] + dy
                        self.paint()
                return 0
            if msg == WM_MOUSELEAVE:
                self.hover = False
                return 0
            if msg == WM_LBUTTONDOWN:
                self.press_at = cursor()
                self.press_anchor = self.anchor()
                self.snap_to = None
                user32.SetCapture(hwnd)
                return 0
            if msg == WM_LBUTTONUP:
                was_drag, at = self.dragging, self.press_at
                self.press_at = None
                self.dragging = False
                user32.ReleaseCapture()
                if was_drag:
                    self.drop()
                elif at:
                    self.click(*cursor())
                return 0
            if msg == WM_CAPTURECHANGED and self.dragging:
                self.press_at = None
                self.dragging = False
                self.drop()
                return 0
            if msg == WM_RBUTTONUP:
                threading.Thread(target=self.open_card, daemon=True).start()
                return 0
            if msg == WM_MBUTTONUP:
                threading.Thread(target=self.open_card, kwargs={"mic": True}, daemon=True).start()
                return 0
            if msg == WM_MOUSEWHEEL:
                delta = ctypes.c_short(wparam >> 16 & 0xFFFF).value
                order = ["s", "m", "l"]
                i = order.index(self.prefs.get("size", "m"))
                j = max(0, min(2, i + (1 if delta > 0 else -1)))
                if j != i:
                    self.resize_to(order[j])
                return 0
            if msg == WM_TIMER:
                self.tick_face()
                return 0
        except Exception:
            log.exception("orb face message %s failed", hex(msg))
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    def resize_to(self, size: str) -> None:
        """Grow or shrink around the orb's centre."""
        old = self.orb_px()
        ax, ay = self.anchor()
        self.prefs["size"] = size
        d = (old - self.orb_px()) / 2
        self.prefs["x"], self.prefs["y"] = round(ax + d), round(ay + d)
        self.save_prefs()
        self.bump()

    def face_origin(self) -> tuple[int, int, int, int, float, float]:
        """Window rect of the face and where the orb's centre sits in it."""
        ax, ay, s = self.geom()
        pad = round(s * 0.14)
        ext = round(PEEK_W * self.dpr() * ease(self.peek_p)) if self.peek_p > 0 else 0
        left = self.peek_left()
        w, h = s + 2 * pad + ext, s + 2 * pad
        x = ax - pad - (ext if left else 0)
        y = ay - pad
        cx = pad + s / 2 + (ext if left else 0)
        return x, y, w, h, cx, pad + s / 2

    def status(self) -> tuple[str, bool]:
        ps = self.page_status if time.time() - self.page_status.get("at", 0) < 90 else {}
        live = self.live
        now = time.time() * 1000
        state = live.get("state") or "idle"
        if state == "speaking":
            state = "speaking" if live.get("speak_until") and now < live["speak_until"] else "idle"
        elif state != "idle" and not (live.get("at") and now - live["at"] < 120_000):
            state = "idle"
        running = [r for r in self.runs if r.get("status") == "running"]
        if ps.get("listening"):
            return "LISTENING", True
        if ps.get("speaking"):
            return "SPEAKING", True
        if ps.get("thinking"):
            return "THINKING", True
        if state != "idle":
            return state.upper(), False
        if running:
            return "WORKING" + (f" · {len(running)}" if len(running) > 1 else ""), False
        return "", False

    def paint(self) -> None:
        if not self.face:
            return
        x, y, w, h, cx, cy = self.face_origin()
        if not self.canvas or (self.canvas.w, self.canvas.h) != (w, h):
            if self.canvas:
                self.canvas.close()
            self.canvas = paint.Canvas(w, h)
        c = self.canvas
        c.clear()
        s = self.geom()[2]
        d = self.dpr()
        label, _ = self.status()
        listening = label == "LISTENING"
        t = time.time() - self.t0
        if self.peek_p > 0 and self.peek:
            ph = s * 0.8
            p = self.peek
            left = self.peek_left()
            px = 0.0 if left else cx
            pwid = (cx if left else w - cx) - 2
            paint.paint_peek(c, px + (2 if left else 0), cy - ph / 2, pwid, ph, self.accent, p["label"], p["body"],
                             p["tone"], d, (18 * d) if left else (s / 2 + 12 * d), (s / 2 + 12 * d) if left else (20 * d),
                             ease(self.peek_p) ** 2)
        paint.paint_ring(c, cx, cy, s, self.accent, t, bool(label), self.agent, label if s >= 120 * d else "",
                         listening, self.hover and not self.dragging and not self.prefs.get("ghost"),
                         (1 + math.sin(t * 4)) / 2)
        land = time.time() - self.land_t
        if land < 0.7 and not self.fly:
            # landing ripple: two rings spread out from the orb and fade
            for lag in (0.0, 0.16):
                k = max(0.0, min(1.0, (land - lag) / 0.5))
                if 0 < k < 1:
                    r = s / 2 * (0.92 + 0.22 * ease(k))
                    c.circle(cx, cy, r, paint.argb(self.accent, 0.85 * (1 - k)), max(1.2, 3.2 * d * (1 - k)))
        if self.unread:
            u = s / 200
            c.circle(cx + 62 * u, cy - 62 * u, 9 * u, paint.argb("#04070b", 0.9))
            c.circle(cx + 62 * u, cy - 62 * u, 6 * u, paint.argb(self.accent))
        c.present(self.face, x, y, self.face_alpha)

    def click(self, x: int, y: int) -> None:
        if self.fly:
            return
        fx, fy, w, h, cx, cy = self.face_origin()
        lx, ly = x - fx, y - fy
        s = self.orb_px()
        if self.hover and not self.prefs.get("ghost"):
            for name, (bx, by, r) in paint.button_centers(cx, cy, s).items():
                if (lx - bx) ** 2 + (ly - by) ** 2 <= (r * 1.25) ** 2:
                    threading.Thread(target=self.open_card, kwargs={"focus": name == "ask", "mic": name == "mic"}, daemon=True).start()
                    return
        if (lx - cx) ** 2 + (ly - cy) ** 2 > (s / 2) ** 2 and self.peek_p > 0.5:
            threading.Thread(target=self.open_card, daemon=True).start()  # clicked the note
            return
        threading.Thread(target=self.restore_app, daemon=True).start()

    def drop(self) -> None:
        """A drag ended: snap to a nearby screen edge (eased), remember the spot."""
        ax, ay = self.anchor()
        s = self.orb_px()
        l, t, r, b = work_area(ax + s // 2, ay + s // 2)
        tx, ty = ax, ay
        if self.prefs.get("snap", True):
            near, gap = round(36 * self.dpr()), round(12 * self.dpr())
            tx = l + gap if ax - l < near else r - s - gap if r - (ax + s) < near else ax
            ty = t + gap if ay - t < near else b - s - gap if b - (ay + s) < near else ay
        self.prefs["x"], self.prefs["y"] = ax, ay
        if (tx, ty) != (ax, ay):
            self.snap_from, self.snap_to, self.snap_t = (ax, ay), (tx, ty), time.time()
        self.save_prefs_soon()

    def save_prefs_soon(self) -> None:
        threading.Thread(target=self.save_prefs, daemon=True).start()
        self.bump()

    def tick_face(self) -> None:
        """Every frame on the UI thread: show/hide, snap, peek slide, fade, paint."""
        self.tick_fade()
        f = self.fly
        if f:
            el = time.time() - f["t0"]
            if f.get("start") and el >= f["hold"]:
                go, f["start"] = f["start"], None
                go()
            if el >= f["hold"] + f["dur"] + 0.04:
                self.fly = None
                if not f.get("done"):
                    self.land_t = time.time()
                if f.get("done"):
                    # landed inside the OS: the window comes back, the floating orb steps aside
                    self.face_alpha = 0
                    if self.face_on:
                        user32.ShowWindow(self.face, SW_HIDE)
                        self.face_on = False
                    self.shown = False
                    try:
                        f["done"]()
                    except Exception:
                        log.exception("restoring after the flight")
                    return
            else:
                self.face_alpha = 255
                if not self.face_on:
                    user32.ShowWindow(self.face, SW_SHOWNOACTIVATE)
                    user32.SetWindowPos(self.face, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
                    self.face_on = True
                self.paint()
                return
        want = self.shown and self.mode == "orb" and self.face is not None
        if self.snap_to:
            k = ease((time.time() - self.snap_t) / 0.22)
            fx, fy = self.snap_from
            tx, ty = self.snap_to
            self.prefs["x"], self.prefs["y"] = round(fx + (tx - fx) * k), round(fy + (ty - fy) * k)
            if k >= 1:
                self.snap_to = None
                self.save_prefs_soon()
        # the note
        out = bool(self.peek) and want and self.prefs.get("peek", True) and not self.prefs.get("ghost") and not self.dragging
        if out and self.peek and time.time() > self.peek["until"] and not self.hover:
            out = False
            self.peek = None
        step = FRAME_MS / 1000 / 0.28
        self.peek_p = min(1.0, self.peek_p + step) if out else max(0.0, self.peek_p - step)
        # opacity
        if not want:
            target = 0
        elif self.prefs.get("ghost"):
            target = 80
        elif self.hover or self.dragging or self.peek_p > 0:
            target = 255
        else:
            target = round(255 * min(1.0, max(0.25, float(self.prefs.get("opacity") or 0.92))))
        if self.face_alpha != target:
            st = 45 if target > self.face_alpha else 30
            self.face_alpha = min(target, self.face_alpha + st) if target > self.face_alpha else max(target, self.face_alpha - st)
        if want and not self.face_on:
            user32.ShowWindow(self.face, SW_SHOWNOACTIVATE)
            user32.SetWindowPos(self.face, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
            self.face_on = True
        if self.face_on:
            self.paint()
            if self.face_alpha == 0 and not want:
                user32.ShowWindow(self.face, SW_HIDE)
                self.face_on = False
        # the card fades in
        if self.card_shown and self.alive() and self.card_alpha < 255:
            self.card_alpha = min(255, self.card_alpha + 64)
            user32.SetLayeredWindowAttributes(self.hwnd, 0, self.card_alpha, LWA_ALPHA)

    def set_ghost(self, on: bool) -> None:
        self.prefs["ghost"] = on
        self.save_prefs()
        if self.face:
            ex = user32.GetWindowLongPtrW(self.face, GWL_EXSTYLE)
            user32.SetWindowLongPtrW(self.face, GWL_EXSTYLE, (ex | WS_EX_TRANSPARENT) if on else (ex & ~WS_EX_TRANSPARENT))
        if on and self.mode == "card":
            self.close_card()
        self.bump()

    def say(self, label: str, body: str, tone: str = "agent", unread: bool = False) -> None:
        """Slide a note out beside the orb."""
        body = re.sub(r"\s+", " ", body or "").strip()
        if not body or self.mode != "orb" or not self.shown:
            return
        self.peek = {"label": label, "body": body[:400], "tone": tone,
                     "until": time.time() + PEEK_S + min(8.0, len(body) / 40)}
        if unread:
            self.unread = True

    # ---- hotkeys + face (UI thread)

    def hotkey(self, what: str) -> None:
        log.info("hotkey: %s", what)
        if what == "ghost":
            self.set_ghost(not self.prefs.get("ghost"))
        elif what == "toggle":
            app = self.find_app()
            if self.fly:
                return
            if app and user32.IsWindowVisible(app) and not user32.IsIconic(app):
                self.fold_app()
            else:
                self.restore_app()
        elif what == "ask":
            if self.mode == "card":
                self.close_card()
            else:
                self.open_card(focus=True)

    def ui_loop(self) -> None:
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
        self._facewndproc = WNDPROC(self.face_wndproc)
        for name, proc in ((f"AgenticOSOrb-{self.port}", self._wndproc), (f"AgenticOSOrbFace-{self.port}", self._facewndproc)):
            cls = WNDCLASSEXW()
            cls.cbSize = ctypes.sizeof(WNDCLASSEXW)
            cls.lpfnWndProc = proc
            cls.hInstance = hinst
            cls.lpszClassName = name
            user32.RegisterClassExW(ctypes.byref(cls))
        ctl = user32.CreateWindowExW(0, f"AgenticOSOrb-{self.port}", "Dark Horse orb", 0, 0, 0, 0, 0, None, None, hinst, None)
        ex = WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE
        if self.prefs.get("ghost"):
            ex |= WS_EX_TRANSPARENT
        self.face = user32.CreateWindowExW(ex, f"AgenticOSOrbFace-{self.port}", f"{self.agent} orb", WS_POPUP,
                                           0, 0, 1, 1, None, None, hinst, None)
        user32.SetTimer(self.face, 1, FRAME_MS, None)
        for i, (action, keys) in enumerate(HOTKEYS.items(), start=1):
            for mods, vk, label in keys:
                if user32.RegisterHotKey(ctl, i, mods | MOD_NOREPEAT, vk):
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
            if fg and fg not in (self.hwnd, self.app, self.face) and is_fullscreen(fg):
                return False
        st = self.app_state()
        if st == "orb":
            return True
        if st == "closed":
            return bool(self.prefs.get("show_when_closed", True))
        return bool(self.prefs.get("always"))

    def ensure(self, force: bool = False) -> None:
        """Keep the card's browser window loaded (hidden), so the card opens at once."""
        if self.old_nonces and time.time() - self.swept > 2:
            self.swept = time.time()
            self.close_strays()
        if self.alive():
            if self.metrics is not None and time.time() - self.last_seen > 60 and self.console_healthy():
                log.info("card page went quiet; reopening it")
                self.close_card_window()
            return
        if self.before is not None and not self.hwnd:
            self.adopt()
            # A slow page is still the same card: wait for it rather than open another next to it.
            if self.hwnd or time.time() - self.launched < (CARD_WAIT_S if self.pending() else 40):
                return
        if (force or self.prefs.get("enabled", True)) and self.console_healthy() and time.time() - self.launched > 45:
            self.launch()

    def one_window(self) -> None:
        """Whatever opened a second OS window (the installed web app, a restored browser session), keep the one
        in use, close the other and bring the kept one up."""
        keep = self.find_app()
        extra = [h for h in aw.find_all(self.port, self.app_titles()) if h != keep]
        self.extras = {h: at for h, at in self.extras.items() if h in extra}
        if not extra or self.fly:
            return
        new = [h for h in extra if h not in self.extras]
        for h in extra:
            if time.time() - self.extras.get(h, 0) > 10:
                self.extras[h] = time.time()
                log.info("closing a second OS window (%s); keeping %s", h, keep)
                user32.PostMessageW(h, WM_CLOSE, 0, 0)
        self.app = keep
        if new:
            threading.Thread(target=self.restore_app, daemon=True).start()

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
        visible, iconic = user32.IsWindowVisible(app), user32.IsIconic(app)
        if visible and not iconic:
            if not self.app_was_open or self.app_hidden:
                self.app_hidden = False
                self.app_was_open = True
                self.dismissed = False
                self.peek = None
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

    def watch_assistant(self) -> None:
        """Follow the assistant's live turn and its tasks; slide notes out when something happens."""
        try:
            self.live = json.loads((APP_DIR / "live.json").read_text(encoding="utf8"))
        except Exception:
            self.live = {}
        if not self.page_status.get("accent_locked"):
            self.accent = theme_for_model(self.live.get("model") or self.page_status.get("model") or "")
        if self.page_status.get("accent"):
            self.accent = self.page_status["accent"]
        fresh = bool(self.live.get("turn_started")) and time.time() * 1000 - self.live["turn_started"] < 180_000
        said, heard = self.live.get("said") or "", self.live.get("heard") or ""
        if self.last_said is not None:
            if fresh and said and said != self.last_said:
                self.say(self.agent.upper(), said, "agent", unread=True)
            elif fresh and heard and heard != self.last_heard and not said:
                self.say("YOU", heard, "you")
        self.last_said, self.last_heard = said, heard
        busy = any(r.get("status") == "running" for r in self.runs)
        if time.time() - self.runs_at > (3 if busy else 10):
            self.runs_at = time.time()
            try:
                req = urllib.request.Request(self.console + "api/chat/runs", headers={"authorization": f"Bearer {self.token}"})
                with urllib.request.urlopen(req, timeout=4) as r:
                    self.runs = json.loads(r.read()).get("runs") or []
            except Exception:
                return
            now = {f"{r.get('thread_id')}:{r.get('started')}": r for r in self.runs}
            if self.run_status is not None:
                for k, r in now.items():
                    if self.run_status.get(k) == "running" and r.get("status") in ("done", "error"):
                        ok = r.get("status") == "done"
                        self.say("DONE" if ok else "STOPPED ON AN ERROR", r.get("title") or "A task", "done" if ok else "error", unread=True)
            self.run_status = {k: r.get("status") for k, r in now.items()}

    def run(self) -> int:
        threading.Thread(target=self.ui_loop, daemon=True).start()
        threading.Thread(target=self.serve, daemon=True).start()
        log.info("orb controller up for %s (app title ends with %r)", self.console, self.app_title)
        for h in chromium_windows(lambda t: bool(re.fullmatch(r"orb [0-9a-f]{8}", t.strip()))):
            user32.PostMessageW(h, WM_CLOSE, 0, 0)  # cards left by an earlier run
        n = 0
        try:
            while not self.stop.is_set():
                n += 1
                try:
                    with self.lock:
                        if n % 7 == 0:
                            self.one_window()
                        self.watch_app()
                        self.ensure()
                        up = self.want_visible()
                        if up != self.shown and not self.fly:
                            self.shown = up
                            if not up and self.mode == "card":
                                self.close_card()
                            self.bump()
                        if self.card_shown and n % 20 == 0:
                            user32.SetWindowPos(self.hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
                        if self.face_on and n % 20 == 0:
                            user32.SetWindowPos(self.face, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
                    if n % 3 == 0:
                        self.watch_assistant()
                except Exception:
                    log.exception("orb tick failed")
                self.stop.wait(0.15)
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
        self.close_card_window()
        try:
            (APP_DIR / f"orb-{self.port}.json").unlink(missing_ok=True)
        except Exception:
            pass
        log.info("orb controller stopped")

    # ---- http (the card page, through the Console's /api/orb)

    def command(self, body: dict) -> dict:
        cmd = body.get("cmd")
        if cmd == "layout":
            if (body.get("mode") or "orb") == "card":
                self.open_card(focus=bool(body.get("focus")))
            else:
                self.close_card()
            return self.state()
        if cmd == "restore":
            threading.Thread(target=self.restore_app, args=(body.get("path"),), daemon=True).start()
            return self.state()
        with self.lock:
            if cmd == "fold":
                if isinstance(body.get("ring"), dict) or body.get("from_page"):
                    threading.Thread(target=self.fold_from_page, args=(body.get("ring"),), daemon=True).start()
                else:
                    threading.Thread(target=self.fold_app, daemon=True).start()
            elif cmd == "dismiss":
                self.dismissed = True
                self.shown = False
                self.close_card()
            elif cmd == "status":
                self.page_status = {**{k: body.get(k) for k in ("speaking", "listening", "thinking", "accent", "accent_locked", "model")},
                                    "at": time.time()}
                if body.get("agent"):
                    self.agent = str(body["agent"])
            elif cmd == "peek":
                self.say(str(body.get("label") or self.agent.upper()), str(body.get("text") or ""), str(body.get("tone") or "agent"),
                         unread=True)
            elif cmd == "prefs":
                patch = {k: v for k, v in (body.get("prefs") or {}).items() if k in DEFAULT_PREFS and k not in ("x", "y")}
                if "ghost" in patch:
                    self.set_ghost(bool(patch.pop("ghost")))
                if patch.get("size") in SIZES and patch["size"] != self.prefs.get("size"):
                    self.resize_to(patch.pop("size"))
                patch.pop("size", None)
                self.prefs.update(patch)
                self.save_prefs()
                if self.app_hidden and self.app and not (self.prefs.get("hide_taskbar", True) and self.prefs.get("enabled", True)):
                    user32.ShowWindow(self.app, SW_SHOWNOACTIVATE)
                    self.app_hidden = False
                if self.card_shown:
                    self.place_card()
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
                if q.get("b") == "1":
                    orb.bridge_seen = time.time()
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
    port, title = 18443, "Dark Horse"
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
