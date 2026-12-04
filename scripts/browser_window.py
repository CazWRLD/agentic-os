"""Real browser windows for the Console's browser panel (Windows).

Sites that refuse to load in a frame (YouTube, sign-in pages, most big sites) open
in an Edge app window laid exactly over the panel, with your normal Edge profile so
sign-ins work. The page asks the Console server, and the server runs this:

  browser_window.py open  <url> <left> <top> <width> <height>   -> prints the window handle
  browser_window.py place <hwnd> <left> <top> <width> <height>  -> moves it, brings it forward
  browser_window.py fit   <hwnd> <left> <top> <width> <height>  -> locks it onto the panel: moves/sizes it
                                                                   there if it isn't, never takes the keyboard
  browser_window.py show  <hwnd>                                -> puts it back over the panel, without taking the keyboard
  browser_window.py park  <hwnd>                                -> lets it drop behind the app (panel hidden, other tab)
  browser_window.py focus <hwnd>                               -> brings it forward
  browser_window.py close <hwnd>
  browser_window.py alive <hwnd>                               -> prints 1 or 0

Coordinates are physical screen pixels. Only http and https addresses open.

The page window is made an OWNED window of the Dark Horse app window while it is over the
panel. Windows always keeps an owned window above its owner, so clicking or typing in the
chat can no longer push the page behind it, yet (unlike always-on-top) it still goes behind
other apps together with Dark Horse. Both are windows of the same Edge process and thread.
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
for fn in ("IsWindow", "IsWindowVisible", "IsIconic", "IsZoomed", "SetForegroundWindow", "BringWindowToTop"):
    getattr(user32, fn).argtypes = [wt.HWND]
user32.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT]
user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]
user32.GetClassNameW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
user32.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
user32.GetForegroundWindow.restype = wt.HWND
user32.GetWindow.argtypes = [wt.HWND, wt.UINT]
user32.GetWindow.restype = wt.HWND
user32.SetWindowLongPtrW.argtypes = [wt.HWND, ctypes.c_int, ctypes.c_ssize_t]
user32.SetWindowLongPtrW.restype = ctypes.c_ssize_t

SW_RESTORE, SWP_SHOWWINDOW, HWND_TOP, WM_CLOSE = 9, 0x0040, 0, 0x0010
SWP_NOSIZE, SWP_NOMOVE, SWP_NOACTIVATE = 0x0001, 0x0002, 0x0010
SW_SHOWNOACTIVATE, GWLP_HWNDPARENT, GW_OWNER = 4, -8, 4
SWP_NOZORDER = 0x0004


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


def _rect(h: int) -> tuple[int, int, int, int]:
    r = wt.RECT()
    user32.GetWindowRect(h, ctypes.byref(r))
    return r.left, r.top, r.right, r.bottom


# The app window's title ends in the app's name; the old names match windows opened before a rename.
TITLE_ENDINGS = ("Dark Horse", "Dark Horses", "Agentic OS")


def app_window(near: tuple[int, int] | None = None, skip: int = 0) -> int:
    """The Dark Horse window: a visible Chromium window titled '... Dark Horse' (or an old name).

    With several, prefer the one you're using (foreground) if the panel is on it, then the
    frontmost one under the panel's middle, then the foreground one, then the biggest.
    """
    found: list[int] = []

    def cb(h, _):
        if int(h) == skip or not user32.IsWindowVisible(h):
            return True
        cls = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(h, cls, 64)
        if not cls.value.startswith("Chrome_WidgetWin"):
            return True
        title = ctypes.create_unicode_buffer(256)
        user32.GetWindowTextW(h, title, 256)
        if title.value.rstrip().endswith(TITLE_ENDINGS):
            found.append(int(h))
        return True

    user32.EnumWindows(EnumProc(cb), 0)
    if not found:
        return 0
    fg = int(user32.GetForegroundWindow() or 0)

    def under(h: int) -> bool:
        l, t, r, b = _rect(h)
        return bool(near) and l <= near[0] < r and t <= near[1] < b

    if fg in found and (not near or under(fg)):
        return fg
    for h in found:  # EnumWindows lists front to back
        if under(h):
            return h
    if fg in found:
        return fg
    return max(found, key=lambda h: (lambda l, t, r, b: (r - l) * (b - t))(*_rect(h)))


def own(h: int, near: tuple[int, int] | None = None) -> None:
    """Keep the page above the app: make the app window its owner."""
    if near is None:
        l, t, r, b = _rect(h)
        near = ((l + r) // 2, (t + b) // 2)
    app = app_window(near, skip=h)
    if app and int(user32.GetWindow(h, GW_OWNER) or 0) != app:
        user32.SetWindowLongPtrW(h, GWLP_HWNDPARENT, app)


def show(h: int) -> None:
    """Back over the panel, owned by the app, without taking the keyboard from the chat."""
    if user32.IsIconic(h):
        user32.ShowWindow(h, SW_RESTORE)
    own(h)
    user32.SetWindowPos(h, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW)


def park(h: int) -> None:
    """The panel is hidden or shows another tab: let the page drop behind the app again.

    Not hidden: a video in it may still be playing, and you should be able to find it.
    """
    app = int(user32.GetWindow(h, GW_OWNER) or 0)
    if app:
        user32.SetWindowLongPtrW(h, GWLP_HWNDPARENT, 0)
        user32.SetWindowPos(h, app, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)


def forward(h: int) -> None:
    if user32.IsIconic(h):
        user32.ShowWindow(h, SW_RESTORE)
    own(h)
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
    own(h, (x + w // 2, y + hgt // 2))
    forward(h)


def fit(h: int, x: int, y: int, w: int, hgt: int) -> None:
    """Lock the page onto the panel: if it was moved, resized, maximized or the app moved,
    put it back exactly over the panel. Keeps its place in the stacking order and never takes
    the keyboard, so it can run every few seconds while you type in the chat."""
    if user32.IsIconic(h) or user32.IsZoomed(h):
        user32.ShowWindow(h, SW_SHOWNOACTIVATE)
    w, hgt = max(320, w), max(240, hgt)
    own(h, (x + w // 2, y + hgt // 2))
    if _rect(h) != (x, y, x + w, y + hgt):
        user32.SetWindowPos(h, 0, x, y, w, hgt, SWP_NOZORDER | SWP_NOACTIVATE)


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
    elif cmd == "fit":
        fit(h, *(int(float(n)) for n in argv[3:7]))
    elif cmd == "show":
        show(h)
    elif cmd == "park":
        park(h)
    elif cmd == "focus":
        forward(h)
    elif cmd == "close":
        user32.PostMessageW(h, WM_CLOSE, 0, 0)
    print(1 if user32.IsWindow(h) and cmd != "close" else 0)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
