"""
Anti-aliased painting for the floating orb (scripts/orb.py), with true per-pixel alpha.

GDI+ (in every Windows) draws into a 32-bit premultiplied-alpha DIB, and the result is
handed to a layered window with UpdateLayeredWindow, so the orb has soft glow, smooth
edges and real transparency over whatever is behind it. Standard library only.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import math

gdiplus = ctypes.WinDLL("gdiplus")
gdi32 = ctypes.WinDLL("gdi32")
user32 = ctypes.WinDLL("user32")

PARGB = 0x000E200B
UNIT_PIXEL = 2
CAP_ROUND = 2


class _StartupInput(ctypes.Structure):
    _fields_ = [("GdiplusVersion", ctypes.c_uint32), ("DebugEventCallback", ctypes.c_void_p),
                ("SuppressBackgroundThread", wt.BOOL), ("SuppressExternalCodecs", wt.BOOL)]


class RectF(ctypes.Structure):
    _fields_ = [("X", ctypes.c_float), ("Y", ctypes.c_float), ("Width", ctypes.c_float), ("Height", ctypes.c_float)]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [("biSize", wt.DWORD), ("biWidth", wt.LONG), ("biHeight", wt.LONG), ("biPlanes", wt.WORD),
                ("biBitCount", wt.WORD), ("biCompression", wt.DWORD), ("biSizeImage", wt.DWORD),
                ("biXPelsPerMeter", wt.LONG), ("biYPelsPerMeter", wt.LONG), ("biClrUsed", wt.DWORD),
                ("biClrImportant", wt.DWORD)]


class BLENDFUNCTION(ctypes.Structure):
    _fields_ = [("BlendOp", ctypes.c_ubyte), ("BlendFlags", ctypes.c_ubyte),
                ("SourceConstantAlpha", ctypes.c_ubyte), ("AlphaFormat", ctypes.c_ubyte)]


class SIZE(ctypes.Structure):
    _fields_ = [("cx", wt.LONG), ("cy", wt.LONG)]


F = ctypes.c_float
VP = ctypes.c_void_p
gdi32.CreateCompatibleDC.argtypes = [wt.HDC]
gdi32.CreateCompatibleDC.restype = wt.HDC
gdi32.CreateDIBSection.argtypes = [wt.HDC, ctypes.c_void_p, wt.UINT, ctypes.POINTER(ctypes.c_void_p), wt.HANDLE, wt.DWORD]
gdi32.CreateDIBSection.restype = wt.HBITMAP
gdi32.SelectObject.argtypes = [wt.HDC, wt.HGDIOBJ]
gdi32.SelectObject.restype = wt.HGDIOBJ
gdi32.DeleteObject.argtypes = [wt.HGDIOBJ]
gdi32.DeleteDC.argtypes = [wt.HDC]
user32.GetDC.argtypes = [wt.HWND]
user32.GetDC.restype = wt.HDC
user32.ReleaseDC.argtypes = [wt.HWND, wt.HDC]
user32.UpdateLayeredWindow.argtypes = [wt.HWND, wt.HDC, ctypes.POINTER(wt.POINT), ctypes.POINTER(SIZE), wt.HDC,
                                       ctypes.POINTER(wt.POINT), wt.COLORREF, ctypes.POINTER(BLENDFUNCTION), wt.DWORD]

_sig = {
    "GdiplusStartup": [ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(_StartupInput), VP],
    "GdipCreateBitmapFromScan0": [ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, VP, ctypes.POINTER(VP)],
    "GdipGetImageGraphicsContext": [VP, ctypes.POINTER(VP)],
    "GdipSetSmoothingMode": [VP, ctypes.c_int],
    "GdipSetPixelOffsetMode": [VP, ctypes.c_int],
    "GdipSetTextRenderingHint": [VP, ctypes.c_int],
    "GdipGraphicsClear": [VP, ctypes.c_uint32],
    "GdipCreatePen1": [ctypes.c_uint32, F, ctypes.c_int, ctypes.POINTER(VP)],
    "GdipSetPenStartCap": [VP, ctypes.c_int],
    "GdipSetPenEndCap": [VP, ctypes.c_int],
    "GdipDrawArc": [VP, VP, F, F, F, F, F, F],
    "GdipDrawLine": [VP, VP, F, F, F, F],
    "GdipDrawEllipse": [VP, VP, F, F, F, F],
    "GdipDrawPath": [VP, VP, VP],
    "GdipCreateSolidFill": [ctypes.c_uint32, ctypes.POINTER(VP)],
    "GdipFillEllipse": [VP, VP, F, F, F, F],
    "GdipFillPath": [VP, VP, VP],
    "GdipCreatePath": [ctypes.c_int, ctypes.POINTER(VP)],
    "GdipAddPathArc": [VP, F, F, F, F, F, F],
    "GdipAddPathEllipse": [VP, F, F, F, F],
    "GdipAddPathLine": [VP, F, F, F, F],
    "GdipClosePathFigure": [VP],
    "GdipDeletePath": [VP],
    "GdipCreatePathGradientFromPath": [VP, ctypes.POINTER(VP)],
    "GdipSetPathGradientCenterColor": [VP, ctypes.c_uint32],
    "GdipSetPathGradientSurroundColorsWithCount": [VP, ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(ctypes.c_int)],
    "GdipSetPathGradientFocusScales": [VP, F, F],
    "GdipCreateFontFamilyFromName": [wt.LPCWSTR, VP, ctypes.POINTER(VP)],
    "GdipCreateFont": [VP, F, ctypes.c_int, ctypes.c_int, ctypes.POINTER(VP)],
    "GdipCreateStringFormat": [ctypes.c_int, ctypes.c_ushort, ctypes.POINTER(VP)],
    "GdipSetStringFormatAlign": [VP, ctypes.c_int],
    "GdipSetStringFormatLineAlign": [VP, ctypes.c_int],
    "GdipSetStringFormatTrimming": [VP, ctypes.c_int],
    "GdipDrawString": [VP, wt.LPCWSTR, ctypes.c_int, VP, ctypes.POINTER(RectF), VP, VP],
    "GdipDeletePen": [VP], "GdipDeleteBrush": [VP], "GdipDeleteGraphics": [VP], "GdipDisposeImage": [VP],
    "GdipDeleteFont": [VP], "GdipDeleteFontFamily": [VP], "GdipDeleteStringFormat": [VP],
}
for _n, _a in _sig.items():
    getattr(gdiplus, _n).argtypes = _a
    getattr(gdiplus, _n).restype = ctypes.c_int

_token = ctypes.c_size_t()
_inp = _StartupInput(1, None, False, False)
gdiplus.GdiplusStartup(ctypes.byref(_token), ctypes.byref(_inp), None)


def argb(rgb: str, a: float = 1.0) -> int:
    rgb = rgb.lstrip("#")
    return (max(0, min(255, round(a * 255))) << 24) | int(rgb[:6], 16)


_families: dict[str, VP] = {}


def _family(name: str) -> VP:
    if name not in _families:
        f = VP()
        for n in (name, "Segoe UI", "Arial"):
            if gdiplus.GdipCreateFontFamilyFromName(n, None, ctypes.byref(f)) == 0:
                break
        _families[name] = f
    return _families[name]


class Canvas:
    """A w x h premultiplied-ARGB surface; draw on it, then present() it to a layered window."""

    def __init__(self, w: int, h: int):
        self.w, self.h = max(1, w), max(1, h)
        bi = BITMAPINFOHEADER(ctypes.sizeof(BITMAPINFOHEADER), self.w, -self.h, 1, 32, 0, 0, 0, 0, 0, 0)
        self.bits = ctypes.c_void_p()
        screen = user32.GetDC(None)
        self.dc = gdi32.CreateCompatibleDC(screen)
        user32.ReleaseDC(None, screen)
        self.dib = gdi32.CreateDIBSection(self.dc, ctypes.byref(bi), 0, ctypes.byref(self.bits), None, 0)
        self.old = gdi32.SelectObject(self.dc, self.dib)
        self.bmp = VP()
        gdiplus.GdipCreateBitmapFromScan0(self.w, self.h, self.w * 4, PARGB, self.bits, ctypes.byref(self.bmp))
        self.g = VP()
        gdiplus.GdipGetImageGraphicsContext(self.bmp, ctypes.byref(self.g))
        gdiplus.GdipSetSmoothingMode(self.g, 4)       # anti-alias
        gdiplus.GdipSetPixelOffsetMode(self.g, 4)     # high quality (half-pixel centred)
        gdiplus.GdipSetTextRenderingHint(self.g, 4)   # grey anti-aliased text (no ClearType fringes on alpha)

    def close(self) -> None:
        if self.g:
            gdiplus.GdipDeleteGraphics(self.g)
            gdiplus.GdipDisposeImage(self.bmp)
            gdi32.SelectObject(self.dc, self.old)
            gdi32.DeleteObject(self.dib)
            gdi32.DeleteDC(self.dc)
            self.g = None

    def clear(self) -> None:
        gdiplus.GdipGraphicsClear(self.g, 0)

    # ---- primitives

    def _pen(self, color: int, width: float, round_cap: bool = False) -> VP:
        p = VP()
        gdiplus.GdipCreatePen1(color, F(width), UNIT_PIXEL, ctypes.byref(p))
        if round_cap:
            gdiplus.GdipSetPenStartCap(p, CAP_ROUND)
            gdiplus.GdipSetPenEndCap(p, CAP_ROUND)
        return p

    def _fill(self, color: int) -> VP:
        b = VP()
        gdiplus.GdipCreateSolidFill(color, ctypes.byref(b))
        return b

    def line(self, x1, y1, x2, y2, color: int, width: float, round_cap: bool = False) -> None:
        p = self._pen(color, width, round_cap)
        gdiplus.GdipDrawLine(self.g, p, x1, y1, x2, y2)
        gdiplus.GdipDeletePen(p)

    def circle(self, cx, cy, r, color: int, width: float = 0) -> None:
        if width:
            p = self._pen(color, width)
            gdiplus.GdipDrawEllipse(self.g, p, cx - r, cy - r, 2 * r, 2 * r)
            gdiplus.GdipDeletePen(p)
        else:
            b = self._fill(color)
            gdiplus.GdipFillEllipse(self.g, b, cx - r, cy - r, 2 * r, 2 * r)
            gdiplus.GdipDeleteBrush(b)

    def arc(self, cx, cy, r, start: float, sweep: float, color: int, width: float) -> None:
        p = self._pen(color, width, True)
        gdiplus.GdipDrawArc(self.g, p, cx - r, cy - r, 2 * r, 2 * r, start, sweep)
        gdiplus.GdipDeletePen(p)

    def radial(self, cx, cy, r, center: int, edge: int, focus: float = 0.0) -> None:
        """A soft disc: center colour held out to `focus` of the radius, then fading to edge colour."""
        path = VP()
        gdiplus.GdipCreatePath(0, ctypes.byref(path))
        gdiplus.GdipAddPathEllipse(path, cx - r, cy - r, 2 * r, 2 * r)
        br = VP()
        gdiplus.GdipCreatePathGradientFromPath(path, ctypes.byref(br))
        gdiplus.GdipSetPathGradientCenterColor(br, center)
        c, n = ctypes.c_uint32(edge), ctypes.c_int(1)
        gdiplus.GdipSetPathGradientSurroundColorsWithCount(br, ctypes.byref(c), ctypes.byref(n))
        if focus:
            gdiplus.GdipSetPathGradientFocusScales(br, F(focus), F(focus))
        gdiplus.GdipFillPath(self.g, br, path)
        gdiplus.GdipDeleteBrush(br)
        gdiplus.GdipDeletePath(path)

    def _round_path(self, x, y, w, h, r) -> VP:
        r = min(r, w / 2, h / 2)
        path = VP()
        gdiplus.GdipCreatePath(0, ctypes.byref(path))
        d = 2 * r
        gdiplus.GdipAddPathArc(path, x, y, d, d, 180, 90)
        gdiplus.GdipAddPathArc(path, x + w - d, y, d, d, 270, 90)
        gdiplus.GdipAddPathArc(path, x + w - d, y + h - d, d, d, 0, 90)
        gdiplus.GdipAddPathArc(path, x, y + h - d, d, d, 90, 90)
        gdiplus.GdipClosePathFigure(path)
        return path

    def round_rect(self, x, y, w, h, r, fill: int, stroke: int = 0, width: float = 1) -> None:
        path = self._round_path(x, y, w, h, r)
        b = self._fill(fill)
        gdiplus.GdipFillPath(self.g, b, path)
        gdiplus.GdipDeleteBrush(b)
        if stroke:
            p = self._pen(stroke, width)
            gdiplus.GdipDrawPath(self.g, p, path)
            gdiplus.GdipDeletePen(p)
        gdiplus.GdipDeletePath(path)

    def text(self, s: str, x, y, w, h, size: float, color: int, bold: bool = False, family: str = "Segoe UI",
             align: int = 0, valign: int = 0, ellipsis: bool = True) -> None:
        if not s:
            return
        font, fmt = VP(), VP()
        gdiplus.GdipCreateFont(_family(family), F(size), 1 if bold else 0, UNIT_PIXEL, ctypes.byref(font))
        gdiplus.GdipCreateStringFormat(0, 0, ctypes.byref(fmt))
        gdiplus.GdipSetStringFormatAlign(fmt, align)
        gdiplus.GdipSetStringFormatLineAlign(fmt, valign)
        if ellipsis:
            gdiplus.GdipSetStringFormatTrimming(fmt, 4)  # word ellipsis
        b = self._fill(color)
        rect = RectF(x, y, w, h)
        gdiplus.GdipDrawString(self.g, s, len(s), font, ctypes.byref(rect), fmt, b)
        gdiplus.GdipDeleteBrush(b)
        gdiplus.GdipDeleteStringFormat(fmt)
        gdiplus.GdipDeleteFont(font)

    def present(self, hwnd, x: int, y: int, alpha: int = 255) -> None:
        screen = user32.GetDC(None)
        blend = BLENDFUNCTION(0, 0, max(0, min(255, alpha)), 1)
        user32.UpdateLayeredWindow(hwnd, screen, ctypes.byref(wt.POINT(x, y)), ctypes.byref(SIZE(self.w, self.h)),
                                   self.dc, ctypes.byref(wt.POINT(0, 0)), 0, ctypes.byref(blend), 2)
        user32.ReleaseDC(None, screen)


# --------------------------------------------------------------------------- the orb

AMBER = "#f5b82e"
RED = "#f87171"


def paint_ring(c: Canvas, cx: float, cy: float, S: float, accent: str, t: float, active: bool,
               name: str, label: str, listening: bool, hover: bool, pulse: float) -> None:
    """The HUD ring, after components/orb/ring.tsx: ticks, two arcs, a glowing core and the name."""
    u = S / 200.0
    col = RED if listening else accent
    # soft halo and smoky glass backing, so it reads on any wallpaper without a hard edge
    c.radial(cx, cy, 112 * u, argb(col, 0.34 if active else 0.22), argb(col, 0), 0.8)
    c.radial(cx, cy, 99 * u, argb("#04070b", 0.86), argb("#04070b", 0.55), 0.55)
    c.circle(cx, cy, 99 * u, argb(col, 0.16), max(1.0, 0.9 * u))
    # ticks (slow turn)
    a0 = t * 360 / (8 if active else 24)
    tw = max(1.0, 1.25 * u)
    for i in range(60):
        a = math.radians(i * 6 + a0)
        r1, r2 = 94 * u, (84 if i % 5 == 0 else 89) * u
        c.line(cx + r1 * math.cos(a), cy + r1 * math.sin(a), cx + r2 * math.cos(a), cy + r2 * math.sin(a),
               argb(col, 0.75 if i % 5 == 0 else 0.5), tw)
    # main ring and its two arcs (counter turn)
    b0 = -t * 360 / (5 if active else 14)
    rw = 6 * u
    c.circle(cx, cy, 76 * u, argb(col, 0.22), rw)
    c.arc(cx, cy, 76 * u, b0, 68, argb(AMBER), rw)
    c.arc(cx, cy, 76 * u, b0 + 151, 45, argb(col), rw)
    # core
    k = 0.75 + 0.25 * pulse if active else 1.0
    c.radial(cx, cy, 40 * u, argb(col, 0.42 * k), argb(col, 0.0), 0.15)
    c.circle(cx, cy, 40 * u, argb(col, 0.95 * k), max(1.0, 1.6 * u))
    # the name, letter-spaced across the ring
    letters = [ch for ch in name.upper() if ch.isalnum()][:9] or ["C"]
    span = 124 * u
    slot = span / len(letters)
    fs = min(slot * 0.8, 16 * u)
    shadow = argb("#000000", 0.6)
    for i, ch in enumerate(letters):
        x = cx - span / 2 + slot * (i + 0.5)
        c.text(ch, x - slot / 2 + 0.6, cy - fs * 0.62 + 0.8, slot, fs * 1.3, fs, shadow, True, "Consolas", 1, 1, False)
        c.text(ch, x - slot / 2, cy - fs * 0.62, slot, fs * 1.3, fs, argb("#e8fff4"), True, "Consolas", 1, 1, False)
        if i < len(letters) - 1:
            c.circle(x + slot / 2, cy + fs * 0.42, max(0.8, 0.9 * u), argb("#e8fff4", 0.7))
    # status word under the name
    if label and not hover:
        c.text(label, cx - 60 * u, cy + 47 * u, 120 * u, 14 * u, max(7.0, 8.5 * u), argb(col, 0.95), True, "Consolas", 1, 1, False)
    if hover:
        paint_buttons(c, cx, cy, S, accent, listening)


def button_centers(cx: float, cy: float, S: float) -> dict[str, tuple[float, float, float]]:
    u = S / 200.0
    r = 15 * u
    return {"mic": (cx - 19 * u, cy + 58 * u, r), "ask": (cx + 19 * u, cy + 58 * u, r)}


def paint_buttons(c: Canvas, cx, cy, S, accent: str, listening: bool) -> None:
    u = S / 200.0
    for name, (x, y, r) in button_centers(cx, cy, S).items():
        c.circle(x, y, r, argb("#0a1016", 0.94))
        c.circle(x, y, r, argb("#ffffff", 0.16), max(1.0, 0.9 * u))
        ink = argb(RED if (name == "mic" and listening) else "#e8fff4", 0.92)
        w = max(1.2, 1.5 * u)
        if name == "mic":
            mw, mh = 5.5 * u, 9 * u
            c.round_rect(x - mw / 2, y - mh * 0.75, mw, mh, mw / 2, ink)
            c.arc(x, y - mh * 0.2, 6 * u, 20, 140, ink, w)
            c.line(x, y + 5.6 * u, x, y + 8 * u, ink, w, True)
        else:  # a speech bubble
            bw, bh = 13 * u, 9.5 * u
            c.round_rect(x - bw / 2, y - bh / 2 - 1.5 * u, bw, bh, 3 * u, 0, ink, w)
            c.line(x - 2.5 * u, y + bh / 2 - 1.5 * u, x - 4.5 * u, y + bh / 2 + 2 * u, ink, w, True)
            for dx in (-3.2, 0, 3.2):
                c.circle(x + dx * u, y - 1.5 * u, max(0.7, 0.95 * u), ink)


def paint_peek(c: Canvas, x: float, y: float, w: float, h: float, accent: str, label: str, body: str,
               tone: str, dpr: float, text_left: float, text_right: float, alpha: float) -> None:
    """The pill that slides out beside the orb with what the assistant said or finished."""
    if w <= h:
        return
    tone_col = RED if tone == "error" else ("#9aa4b2" if tone == "you" else accent)
    c.round_rect(x + 2, y + 4, w, h, h / 2, argb("#000000", 0.25 * alpha))          # shadow
    c.round_rect(x, y, w, h, h / 2, argb("#090e14", 0.95 * alpha), argb(tone_col, 0.28 * alpha), max(1.0, dpr))
    tx, tw = x + text_left, w - text_left - text_right
    if tw < 40:
        return
    ly = y + h * 0.16
    c.text(label, tx, ly, tw, 13 * dpr, 9.5 * dpr, argb(tone_col, alpha), True, "Consolas", 0, 0, True)
    c.text(body, tx, ly + 15 * dpr, tw, h - (ly - y) - 15 * dpr - h * 0.12, 12.5 * dpr, argb("#e9eef3", alpha), False, "Segoe UI", 0, 0, True)
