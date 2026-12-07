"""
One Dark Horse window per Console port. Windows only, standard library only.

Everything that opens the OS window (the tray app, the orb, start_celeste.py) goes through
open_or_focus(). It looks for an open window first and opens one only when there is none,
holding a named mutex from the look until the new window is on screen. Without that, two
clicks close together both look, both find nothing, and both open a window.

A window is recognised by a tag (a window property holding the port) put on it when it was
opened, so it still counts while its page loads or shows an error. Windows opened before
the tag existed are recognised by their title.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import os
import time

TAG = "DarkHorsePort"
# The window's title ends in the app's name; the old names match windows opened before a rename.
TITLES = ("Dark Horse", "Dark Horses", "Agentic OS")
SPLASH_PAGE = "starting.html"
OPEN_WAIT_S = 60   # how long a new browser window gets to appear
LOCK_WAIT_S = 75   # longer than OPEN_WAIT_S: a second click waits for the first one's window

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
WNDENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
user32.EnumWindows.argtypes = [WNDENUMPROC, wt.LPARAM]
user32.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
user32.GetClassNameW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
for _fn in ("IsWindow", "IsWindowVisible", "IsIconic", "SetForegroundWindow", "BringWindowToTop"):
    getattr(user32, _fn).argtypes = [wt.HWND]
user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
user32.SetPropW.argtypes = [wt.HWND, wt.LPCWSTR, wt.HANDLE]
user32.GetPropW.argtypes = [wt.HWND, wt.LPCWSTR]
user32.GetPropW.restype = wt.HANDLE
kernel32.CreateMutexW.argtypes = [wt.LPVOID, wt.BOOL, wt.LPCWSTR]
kernel32.CreateMutexW.restype = wt.HANDLE
kernel32.WaitForSingleObject.argtypes = [wt.HANDLE, wt.DWORD]
kernel32.WaitForSingleObject.restype = wt.DWORD
kernel32.ReleaseMutex.argtypes = [wt.HANDLE]
kernel32.CloseHandle.argtypes = [wt.HANDLE]

SW_SHOW, SW_RESTORE = 5, 9
WAIT_OBJECT_0, WAIT_ABANDONED = 0, 0x80
ERROR_ALREADY_EXISTS = 183


def app_titles() -> tuple[str, ...]:
    """A side-by-side preview sets AOS_WINDOW_TITLE (app/layout.tsx uses it too), so it never takes the live window."""
    own = os.environ.get("AOS_WINDOW_TITLE")
    return (own,) if own else TITLES


def title_of(hwnd: int) -> str:
    b = ctypes.create_unicode_buffer(300)
    user32.GetWindowTextW(hwnd, b, 300)
    return b.value


def browser_windows() -> list[int]:
    """Every top-level Chromium window, hidden ones too, front to back."""
    found: list[int] = []

    def cb(hwnd, _):
        b = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(hwnd, b, 64)
        if b.value == "Chrome_WidgetWin_1":
            found.append(hwnd)
        return True

    user32.EnumWindows(WNDENUMPROC(cb), 0)
    return found


def is_app_window(hwnd: int, port: int, titles: tuple[str, ...] | None = None) -> bool:
    if not hwnd or not user32.IsWindow(hwnd):
        return False
    tag = user32.GetPropW(hwnd, TAG)
    if tag:
        return tag == port
    return title_of(hwnd).rstrip().endswith(titles or app_titles())


def find_all(port: int, titles: tuple[str, ...] | None = None) -> list[int]:
    return [h for h in browser_windows() if is_app_window(h, port, titles)]


def find(port: int, include_hidden: bool = True, titles: tuple[str, ...] | None = None) -> int | None:
    """The OS window for this port, a visible one first. Hidden means folded into the orb."""
    wins = find_all(port, titles)
    visible = [h for h in wins if user32.IsWindowVisible(h)]
    return (visible or (wins if include_hidden else []) or [None])[0]


def focus(hwnd: int) -> None:
    if not user32.IsWindowVisible(hwnd):
        user32.ShowWindow(hwnd, SW_SHOW)
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_RESTORE)
    user32.SetForegroundWindow(hwnd)
    user32.BringWindowToTop(hwnd)


def _just_opened(before: set[int]) -> int | None:
    """The window a launch produced. Until its page loads, Edge titles it with the address (127.0.0.1_/)."""
    for h in browser_windows():
        t = title_of(h).strip()
        if h in before or user32.GetPropW(h, TAG) or t.startswith("orb ") or "/orb" in t:
            continue
        if t.endswith(app_titles()) or t.startswith("127.0.0.1") or SPLASH_PAGE in t or t.startswith("Starting ·"):
            return h
    return None


def open_or_focus(port: int, launch, show=focus) -> str:
    """
    Bring the OS window forward, or open it when there is none.
    launch() starts the browser and returns False when it couldn't open an app window.
    Returns "focused", "opened", or "busy" (another open is still in progress; nothing was opened).
    """
    lock = kernel32.CreateMutexW(None, False, f"Local\\AgenticOS-Window-{port}")
    if not lock:
        return "busy"
    try:
        if kernel32.WaitForSingleObject(lock, LOCK_WAIT_S * 1000) not in (WAIT_OBJECT_0, WAIT_ABANDONED):
            return "busy"
        try:
            hwnd = find(port)
            if hwnd:
                show(hwnd)
                return "focused"
            before = set(browser_windows())
            if launch() is False:
                return "opened"
            deadline = time.time() + OPEN_WAIT_S
            while time.time() < deadline:
                hwnd = _just_opened(before)
                if hwnd:
                    user32.SetPropW(hwnd, TAG, port)
                    break
                time.sleep(0.1)
            return "opened"
        finally:
            kernel32.ReleaseMutex(lock)
    finally:
        kernel32.CloseHandle(lock)


def claim_instance(port: int, hand_over, wait_s: float = 60) -> int | None:
    """
    Become the one tray app for this port: returns the mutex handle to keep until exit.
    Returns None when another one runs. hand_over() tells it to show its window and returns
    False while it isn't reachable: still starting (try again), or quitting (its mutex frees
    up and this process takes over).
    """
    deadline = time.time() + wait_s
    while True:
        ctypes.set_last_error(0)
        h = kernel32.CreateMutexW(None, False, f"Local\\AgenticOS-{port}")
        if h and ctypes.get_last_error() != ERROR_ALREADY_EXISTS:
            return h
        if h:
            kernel32.CloseHandle(h)
        if hand_over() or time.time() > deadline:
            return None
        time.sleep(0.3)
