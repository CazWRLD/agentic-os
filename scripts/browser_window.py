"""Real browser windows for the Console's browser panel (Windows).

Sites that refuse to load in a frame (YouTube, sign-in pages, most big sites) open
in an Edge app window laid exactly over the panel, with your normal Edge profile so
sign-ins work. The page asks the Console server, and the server runs this:

  browser_window.py open  <url> <left> <top> <width> <height>   -> prints the window handle
                                                                   (tradingview.com: its own profile, reused if open)
  browser_window.py place <hwnd> <left> <top> <width> <height>  -> moves it, brings it forward
  browser_window.py fit   <hwnd> <left> <top> <width> <height>  -> locks it onto the panel: moves/sizes it
                                                                   there if it isn't, never takes the keyboard
  browser_window.py show  <hwnd>                                -> puts it back over the panel, without taking the keyboard
  browser_window.py park  <hwnd>                                -> lets it drop behind the app (panel hidden, other tab)
  browser_window.py focus <hwnd>                               -> brings it forward
  browser_window.py close <hwnd>
  browser_window.py alive <hwnd>                               -> prints 1 or 0
  browser_window.py capture <hwnd|0> <left> <top> <width> <height> [<win l t r b>]
                                                                -> the panel as a base64 JPEG (~1280px), never saved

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


def app_window(near: tuple[int, int] | None = None, skip: int = 0, like: tuple[int, int, int, int] | None = None) -> int:
    """The Dark Horse window: a visible Chromium window titled '... Dark Horse' (or an old name).

    With several, prefer the one you're using (foreground) if the panel is on it, then the
    frontmost one under the panel's middle, then the foreground one, then the biggest.
    like: the page's own window rect (left, top, right, bottom) as the page reports it; when
    given, only windows at that spot count (two Dark Horse windows open side by side or stacked).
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
    if like:
        at = [h for h in found if all(abs(a - b) <= 16 for a, b in zip(_rect(h), like))]
        found = at or found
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


class _BIH(ctypes.Structure):
    _fields_ = [("biSize", wt.DWORD), ("biWidth", wt.LONG), ("biHeight", wt.LONG), ("biPlanes", wt.WORD),
                ("biBitCount", wt.WORD), ("biCompression", wt.DWORD), ("biSizeImage", wt.DWORD),
                ("a", wt.LONG), ("b", wt.LONG), ("c", wt.DWORD), ("d", wt.DWORD)]


class _GUID(ctypes.Structure):
    _fields_ = [("d1", wt.DWORD), ("d2", wt.WORD), ("d3", wt.WORD), ("d4", ctypes.c_ubyte * 8)]

    @classmethod
    def of(cls, s: str) -> "_GUID":
        import uuid
        u = uuid.UUID(s)
        return cls(u.fields[0], u.fields[1], u.fields[2], (ctypes.c_ubyte * 8)(*u.bytes[8:]))


class _EncParam(ctypes.Structure):
    _fields_ = [("guid", _GUID), ("count", wt.ULONG), ("type", wt.ULONG), ("value", ctypes.c_void_p)]


class _EncParams(ctypes.Structure):
    _fields_ = [("count", wt.UINT), ("param", _EncParam * 1)]


def _gdi():
    gdi32 = ctypes.WinDLL("gdi32")
    user32.GetWindowDC.argtypes = [wt.HWND]
    user32.GetWindowDC.restype = wt.HDC
    user32.GetDC.argtypes = [wt.HWND]
    user32.GetDC.restype = wt.HDC
    user32.ReleaseDC.argtypes = [wt.HWND, wt.HDC]
    user32.PrintWindow.argtypes = [wt.HWND, wt.HDC, wt.UINT]
    gdi32.CreateCompatibleDC.argtypes = [wt.HDC]
    gdi32.CreateCompatibleDC.restype = wt.HDC
    gdi32.CreateCompatibleBitmap.argtypes = [wt.HDC, ctypes.c_int, ctypes.c_int]
    gdi32.CreateCompatibleBitmap.restype = wt.HBITMAP
    gdi32.SelectObject.argtypes = [wt.HDC, wt.HGDIOBJ]
    gdi32.SelectObject.restype = wt.HGDIOBJ
    gdi32.GetDIBits.argtypes = [wt.HDC, wt.HBITMAP, wt.UINT, wt.UINT, ctypes.c_void_p, ctypes.c_void_p, wt.UINT]
    gdi32.DeleteObject.argtypes = [wt.HGDIOBJ]
    gdi32.DeleteDC.argtypes = [wt.HDC]
    gdi32.SetStretchBltMode.argtypes = [wt.HDC, ctypes.c_int]
    gdi32.StretchBlt.argtypes = [wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                 wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.DWORD]
    return gdi32


def _jpeg(hbmp, quality: int) -> bytes:
    """Encode a GDI bitmap as JPEG in memory with GDI+ (built into Windows: no Pillow needed)."""
    gp = ctypes.WinDLL("gdiplus")
    ole = ctypes.WinDLL("ole32")

    class _StartIn(ctypes.Structure):
        _fields_ = [("version", wt.UINT), ("cb", ctypes.c_void_p), ("noThread", wt.BOOL), ("noCodecs", wt.BOOL)]

    token = ctypes.c_size_t()
    if gp.GdiplusStartup(ctypes.byref(token), ctypes.byref(_StartIn(1, None, False, False)), None):
        raise OSError("GDI+ didn't start")
    bmp = ctypes.c_void_p()
    stream = ctypes.c_void_p()
    try:
        if gp.GdipCreateBitmapFromHBITMAP(ctypes.c_void_p(hbmp), None, ctypes.byref(bmp)):
            raise OSError("GDI+ couldn't read the bitmap")
        ole.CreateStreamOnHGlobal.argtypes = [ctypes.c_void_p, wt.BOOL, ctypes.POINTER(ctypes.c_void_p)]
        if ole.CreateStreamOnHGlobal(None, True, ctypes.byref(stream)):
            raise OSError("no memory stream")
        q = wt.ULONG(quality)
        params = _EncParams(1, (_EncParam * 1)(_EncParam(_GUID.of("1d5be4b5-fa4a-452d-9cdd-5db35105e7eb"), 1, 4,
                                                         ctypes.cast(ctypes.byref(q), ctypes.c_void_p))))
        jpeg = _GUID.of("557cf401-1a04-11d3-9a73-0000f81ef32e")
        if gp.GdipSaveImageToStream(bmp, stream, ctypes.byref(jpeg), ctypes.byref(params)):
            raise OSError("JPEG encode failed")
        hglobal = ctypes.c_void_p()
        ole.GetHGlobalFromStream.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
        ole.GetHGlobalFromStream(stream, ctypes.byref(hglobal))
        kernel32.GlobalSize.argtypes = [ctypes.c_void_p]
        kernel32.GlobalSize.restype = ctypes.c_size_t
        kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
        size = kernel32.GlobalSize(hglobal)
        ptr = kernel32.GlobalLock(hglobal)
        try:
            return ctypes.string_at(ptr, size)
        finally:
            kernel32.GlobalUnlock(hglobal)
    finally:
        if stream:  # IUnknown::Release (vtable slot 2) frees the memory too
            release = ctypes.WINFUNCTYPE(wt.ULONG, ctypes.c_void_p)(ctypes.cast(stream, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0][2])
            release(stream)
        if bmp:
            gp.GdipDisposeImage(bmp)
        gp.GdiplusShutdown(token)


def _shot(src: int, box: tuple[int, int, int, int], max_w: int, quality: int) -> bytes | None:
    """One picture of box (l, t, w, h, in the source's own pixels), shrunk to max_w wide, as JPEG bytes.

    src: a window handle, drawn with PrintWindow (its own pixels, even where something covers it);
    0: the screen itself. Returns None when the picture comes back empty (all black).
    """
    gdi32 = _gdi()
    bx, by, bw, bh = box
    if bw <= 20 or bh <= 20:
        return None
    screen = user32.GetDC(None)
    src_dc = mem = full = old_full = None
    try:
        if src:
            l, t, r, b = _rect(src)
            if r - l <= 0 or b - t <= 0 or user32.IsIconic(src):
                return None
            src_dc = gdi32.CreateCompatibleDC(screen)
            full = gdi32.CreateCompatibleBitmap(screen, r - l, b - t)
            old_full = gdi32.SelectObject(src_dc, full)
            if not user32.PrintWindow(src, src_dc, 2):  # PW_RENDERFULLCONTENT: Chromium's content too
                return None
            from_dc = src_dc
        else:
            from_dc = screen
        ow = min(bw, max_w)
        oh = max(1, round(bh * ow / bw))
        mem = gdi32.CreateCompatibleDC(screen)
        out = gdi32.CreateCompatibleBitmap(screen, ow, oh)
        old = gdi32.SelectObject(mem, out)
        try:
            gdi32.SetStretchBltMode(mem, 4)  # HALFTONE: smooth downscale
            gdi32.StretchBlt(mem, 0, 0, ow, oh, from_dc, bx, by, bw, bh, 0x00CC0020)  # SRCCOPY
            gdi32.SelectObject(mem, old)
            bi = _BIH(ctypes.sizeof(_BIH), ow, -oh, 1, 32, 0, 0, 0, 0, 0, 0)
            buf = ctypes.create_string_buffer(ow * oh * 4)
            gdi32.GetDIBits(mem, out, 0, oh, buf, ctypes.byref(bi), 0)
            if not buf.raw.strip(b"\x00"):  # PrintWindow can come back black on some GPU paths
                return None
            return _jpeg(out, quality)
        finally:
            gdi32.DeleteObject(out)
    finally:
        if mem:
            gdi32.DeleteDC(mem)
        if src_dc:
            gdi32.SelectObject(src_dc, old_full)
            gdi32.DeleteObject(full)
            gdi32.DeleteDC(src_dc)
        user32.ReleaseDC(None, screen)


def capture(h: int, x: int, y: int, w: int, hgt: int, like: tuple[int, int, int, int] | None = None,
            max_w: int = 1280, quality: int = 72) -> str:
    """What the browser panel shows right now, as a base64 JPEG (at most ~1280px wide), never saved.

    h: the page's own window when it is over the panel (its pixels, even if partly covered);
    0: the panel area of the Dark Horse window (frames, the Reader, the video player).
    Uses only Windows itself (GDI + GDI+), so it works with any Python. Nothing touches the
    disk: the image only goes back on stdout to the server.
    """
    import base64

    data = None
    if h and user32.IsWindow(h):
        l, t, r, b = _rect(h)
        data = _shot(h, (0, 0, r - l, b - t), max_w, quality)
        sx, sy, sw, sh = l, t, r - l, b - t
    else:
        sx, sy, sw, sh = x, y, w, hgt
        app = app_window((x + w // 2, y + hgt // 2), like=like)
        if app:
            l, t, r, b = _rect(app)
            cx, cy = max(0, x - l), max(0, y - t)
            data = _shot(app, (cx, cy, min(r - l, x - l + w) - cx, min(b - t, y - t + hgt) - cy), max_w, quality)
    if data is None:  # fall back to the screen under the panel
        data = _shot(0, (sx, sy, sw, sh), max_w, quality)
    return base64.b64encode(data).decode("ascii") if data else ""


# TradingView opens in its own Edge profile with a local debugging port, so the assistant can
# drive the chart you see (scripts/tradingview.mjs). Edge won't allow that on your normal profile.
TV_PORT = int(os.environ.get("TRADINGVIEW_CDP_PORT") or 9333)
TV_PROFILE = os.path.join(os.path.expanduser("~"), ".hermes", "agentic-os", "tradingview-browser")


def is_tradingview(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return host == "tradingview.com" or host.endswith(".tradingview.com")


def _listening_pid(port: int) -> int:
    """The process listening on 127.0.0.1:<port>, or 0."""
    try:
        out = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True, timeout=5,
                             creationflags=0x08000000).stdout
    except (OSError, subprocess.SubprocessError):
        return 0
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[1].endswith(f":{port}") and parts[3].upper() == "LISTENING":
            try:
                return int(parts[4])
            except ValueError:
                return 0
    return 0


def tradingview_window() -> int:
    """TradingView's window if its browser is already running (the assistant may have opened it)."""
    pid = _listening_pid(TV_PORT)
    if not pid:
        return 0
    mine = [h for h in edge_windows() if window_pid(h) == pid]
    return max(mine) if mine else 0


def open_window(url: str, x: int, y: int, w: int, hgt: int) -> int:
    if urlparse(url).scheme not in ("http", "https"):
        raise SystemExit("only http and https addresses open")
    tv = is_tradingview(url)
    if tv:
        h = tradingview_window()
        if h:  # already open: put it over the panel instead of opening a second one
            for _ in range(3):
                place(h, x, y, w, hgt)
                time.sleep(0.12)
            return h
        os.makedirs(TV_PROFILE, exist_ok=True)
    before = edge_windows()
    extra = [f"--user-data-dir={TV_PROFILE}", f"--remote-debugging-port={TV_PORT}", "--no-first-run",
             "--no-default-browser-check"] if tv else []
    subprocess.Popen([edge(), *extra, f"--app={url}", f"--window-position={x},{y}", f"--window-size={w},{hgt}"],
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


def window_pid(h: int) -> int:
    pid = wt.DWORD(0)
    user32.GetWindowThreadProcessId(h, ctypes.byref(pid))
    return int(pid.value)


def close_if_ours(h: int, pid: int, keep_tradingview: bool = False) -> int:
    """Close a page window opened earlier, only if it is still that same window: same Edge
    process, an Edge window, and not the app's own window (handles get reused after it closes)."""
    if not user32.IsWindow(h) or h not in edge_windows() or window_pid(h) != pid:
        return 0
    if keep_tradingview and pid == _listening_pid(TV_PORT):
        return 0  # TradingView is opening again: its window is reused, not closed
    buf = ctypes.create_unicode_buffer(512)
    user32.GetWindowTextW(h, buf, 512)
    if buf.value.rstrip().endswith(TITLE_ENDINGS):
        return 0
    user32.PostMessageW(h, WM_CLOSE, 0, 0)
    return 1


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__)
        return 2
    cmd = argv[1]
    if cmd == "open":
        url, *nums = argv[2:7]
        print(open_window(url, *(int(float(n)) for n in nums)))
        return 0
    if cmd == "pid":
        print(window_pid(int(argv[2])) if user32.IsWindow(int(argv[2])) else 0)
        return 0
    if cmd == "close_if_ours":
        print(close_if_ours(int(argv[2]), int(argv[3]), len(argv) > 4 and argv[4] == "1"))
        return 0
    if cmd == "capture":
        h = int(argv[2])
        nums = [int(float(n)) for n in argv[3:11]]
        print(capture(h, *nums[:4], like=tuple(nums[4:8]) if len(nums) == 8 else None))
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
