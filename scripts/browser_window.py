"""Real browser windows for the Console's browser panel (Windows).

Sites that refuse to load in a frame (YouTube, sign-in pages, most big sites) open
in an Edge app window laid exactly over the panel, with your normal Edge profile so
sign-ins work. The page asks the Console server, and the server runs this:

  browser_window.py open  <url> <left> <top> <width> <height>   -> prints the window handle
  browser_window.py place <hwnd> <left> <top> <width> <height>  -> moves it, brings it forward
  browser_window.py focus <hwnd>                               -> brings it forward
  browser_window.py close <hwnd>
  browser_window.py alive <hwnd>                               -> prints 1 or 0

Coordinates are physical screen pixels. Only http and https addresses open.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import os
import subprocess
import sys
import time
from urllib.parse import urlparse

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
try:
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))  # per-monitor v2: real pixels
except (AttributeError, OSError):
    pass

EnumProc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
user32.EnumWindows.argtypes = [EnumProc, wt.LPARAM]
for fn in ("IsWindow", "IsWindowVisible", "IsIconic", "SetForegroundWindow", "BringWindowToTop"):
    getattr(user32, fn).argtypes = [wt.HWND]
user32.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT]
user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]
user32.GetClassNameW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]

SW_RESTORE, SWP_SHOWWINDOW, HWND_TOP, WM_CLOSE = 9, 0x0040, 0, 0x0010


def edge() -> str:
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LOCALAPPDATA")):
        if base:
            p = os.path.join(base, "Microsoft", "Edge", "Application", "msedge.exe")
            if os.path.exists(p):
                return p
    return "msedge.exe"


def edge_windows() -> set[int]:
    found: set[int] = set()

    def cb(h, _):
        buf = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(h, buf, 64)
        if buf.value.startswith("Chrome_WidgetWin") and user32.IsWindowVisible(h):
            found.add(int(h))
        return True

    user32.EnumWindows(EnumProc(cb), 0)
    return found


def forward(h: int) -> None:
    if user32.IsIconic(h):
        user32.ShowWindow(h, SW_RESTORE)
    # Windows only lets the foreground app hand focus over; borrow the foreground
    # thread's input for a moment so the new window can come to the front.
    fg = user32.GetForegroundWindow()
    me = kernel32.GetCurrentThreadId()
    other = user32.GetWindowThreadProcessId(fg, None) if fg else 0
    if other and other != me:
        user32.AttachThreadInput(me, other, True)
    user32.BringWindowToTop(h)
    user32.SetForegroundWindow(h)
    if other and other != me:
        user32.AttachThreadInput(me, other, False)


def place(h: int, x: int, y: int, w: int, hgt: int) -> None:
    if user32.IsIconic(h):
        user32.ShowWindow(h, SW_RESTORE)
    user32.SetWindowPos(h, HWND_TOP, x, y, max(320, w), max(240, hgt), SWP_SHOWWINDOW)
    forward(h)


def open_window(url: str, x: int, y: int, w: int, hgt: int) -> int:
    if urlparse(url).scheme not in ("http", "https"):
        raise SystemExit("only http and https addresses open")
    before = edge_windows()
    subprocess.Popen([edge(), f"--app={url}", f"--window-position={x},{y}", f"--window-size={w},{hgt}"],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     creationflags=0x00000008 | 0x08000000)  # detached, no console
    deadline = time.time() + 12
    while time.time() < deadline:
        time.sleep(0.15)
        new = edge_windows() - before
        if new:
            h = max(new)
            # Edge restores an app window's last size and place; put it over the panel instead.
            for _ in range(3):
                place(h, x, y, w, hgt)
                time.sleep(0.12)
            return h
    return 0


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__)
        return 2
    cmd = argv[1]
    if cmd == "open":
        url, *nums = argv[2:7]
        print(open_window(url, *(int(float(n)) for n in nums)))
        return 0
    h = int(argv[2])
    if not user32.IsWindow(h):
        print(0)
        return 0
    if cmd == "place":
        place(h, *(int(float(n)) for n in argv[3:7]))
    elif cmd == "focus":
        forward(h)
    elif cmd == "close":
        user32.PostMessageW(h, WM_CLOSE, 0, 0)
    print(1 if user32.IsWindow(h) and cmd != "close" else 0)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
