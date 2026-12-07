"""
Dark Horse stays one app: python scripts/test_single_instance.py   (Windows, needs Edge or Chrome)

Runs against a stand-in Console on a side port, with its own window title, browser profile and
home folder, so the live app is never touched. Browser windows flash up while it runs.
"""
import ctypes
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
TITLE = "DH single instance test"
TMP = Path(tempfile.mkdtemp(prefix="dh-single-"))
os.environ.update(AOS_WINDOW_TITLE=TITLE, USERPROFILE=str(TMP))  # before the imports: they read the home folder
(TMP / ".hermes" / "agentic-os" / "logs").mkdir(parents=True)
sys.path.insert(0, str(HERE))
import app_window as aw  # noqa: E402
import orb  # noqa: E402

DELAY = {"s": 0.0}   # how slow the Console's pages are


class Page(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        health = self.path.startswith("/api/health")
        if not health:
            time.sleep(DELAY["s"])
        title = f"orb {self.path.split('n=')[-1]}" if self.path.startswith("/orb") else TITLE
        body = b'{"name": "agentic-os-console"}' if health else f"<title>{title}</title>ok".encode()
        try:
            self.send_response(200)
            self.send_header("content-type", "application/json" if health else "text/html")
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            pass


SRV = ThreadingHTTPServer(("127.0.0.1", 0), Page)
SRV.daemon_threads = True
PORT = SRV.server_address[1]
threading.Thread(target=SRV.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{PORT}/"
OPENED: list[str] = []
PROFILE = {"dir": TMP / "edge"}   # one per test: a launch into a browser that is still closing gets lost


def browser(url: str) -> bool:
    OPENED.append(url)
    subprocess.Popen([orb.browser_exe(), f"--user-data-dir={PROFILE['dir']}", "--no-first-run",
                      "--no-default-browser-check", f"--app={url}", "--window-size=500,300"])
    return True


def wait(cond, s: float = 20):
    end = time.time() + s
    while time.time() < end:
        v = cond()
        if v:
            return v
        time.sleep(0.1)
    return cond()


START = set(aw.browser_windows())


def ours() -> list[int]:
    """Windows this test opened (the app and the orb's card)."""
    return [h for h in aw.browser_windows() if h not in START
            and (aw.title_of(h).startswith((TITLE, "orb ", "127.0.0.1")))]


def close_ours() -> None:
    for h in ours():
        aw.user32.PostMessageW(h, 0x0010, 0, 0)
    wait(lambda: not ours(), 10)


# A tray app with the real main(), tray window and hand-over, but nothing to supervise.
CHILD = f"""
import sys; sys.path.insert(0, {str(HERE)!r})
import agentic_os as a, os, subprocess, orb
a.App.supervise = lambda self: None
def browser(url):
    print("LAUNCH", flush=True)
    subprocess.Popen([orb.browser_exe(), "--user-data-dir=" + os.environ["DH_TEST_PROFILE"], "--no-first-run",
                      "--no-default-browser-check", "--app=" + url, "--window-size=500,300"])
    return True
a.sc.open_app_window = browser
r = a.main(sys.argv[1:]); print("EXIT", r, flush=True)
"""


class SingleInstance(unittest.TestCase):
    def setUp(self):
        DELAY["s"] = 0.0
        OPENED.clear()
        PROFILE["dir"] = TMP / self._testMethodName
        os.environ["DH_TEST_PROFILE"] = str(PROFILE["dir"])

    def tearDown(self):
        close_ours()

    def test_simultaneous_opens_make_one_window(self):
        DELAY["s"] = 3.0  # nothing has the app's title yet when the later clicks arrive
        out: list[str] = []
        ts = [threading.Thread(target=lambda: out.append(aw.open_or_focus(PORT, lambda: browser(URL)))) for _ in range(5)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(sorted(out), ["focused"] * 4 + ["opened"])
        self.assertEqual(len(OPENED), 1)
        self.assertEqual(len(ours()), 1, repr([(h, h in START, aw.title_of(h)) for h in aw.browser_windows()
                                               if aw.user32.GetPropW(h, aw.TAG)]))

    def test_folded_window_comes_back(self):
        aw.open_or_focus(PORT, lambda: browser(URL))
        h = aw.find(PORT)
        self.assertTrue(h)
        aw.user32.ShowWindow(h, 0)
        self.assertIsNone(aw.find(PORT, include_hidden=False))
        self.assertEqual(aw.open_or_focus(PORT, lambda: browser(URL)), "focused")
        self.assertTrue(aw.user32.IsWindowVisible(h))
        self.assertEqual(len(OPENED), 1)

    def test_other_port_is_not_taken(self):
        aw.open_or_focus(PORT, lambda: browser(URL))
        wait(lambda: aw.title_of(aw.find(PORT) or 0) == TITLE)
        self.assertIsNone(aw.find(PORT + 1))

    def test_second_launcher_exits_and_focuses_the_first(self):
        args = [sys.executable, "-c", CHILD, "--port", str(PORT), "--no-gateway"]
        first = subprocess.Popen(args + ["--background"], stdout=subprocess.PIPE, text=True)
        try:
            tray = f"AgenticOSTray-{PORT}"
            # As soon as the first one holds the mutex, tray window or not: the second must hand over, not give up.
            def claimed():
                m = aw.kernel32.OpenMutexW(0x00100000, False, f"Local\AgenticOS-{PORT}")
                return bool(m and aw.kernel32.CloseHandle(m))
            aw.kernel32.OpenMutexW.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_wchar_p]
            aw.kernel32.OpenMutexW.restype = ctypes.c_void_p
            self.assertTrue(wait(claimed, 60))
            second = subprocess.run(args, capture_output=True, text=True, timeout=90)
            self.assertIn("EXIT 0", second.stdout, second.stderr)
            self.assertNotIn("LAUNCH", second.stdout)
            self.assertIsNone(first.poll())
            h = wait(lambda: aw.find(PORT), 60)
            self.assertTrue(h, "the first instance opened the window")
            wait(lambda: aw.user32.GetPropW(h, aw.TAG) and aw.title_of(h) == TITLE)
            aw.user32.ShowWindow(h, 6)  # minimized
            third = subprocess.run(args, capture_output=True, text=True, timeout=60)
            self.assertIn("EXIT 0", third.stdout, third.stderr)
            self.assertTrue(wait(lambda: not aw.user32.IsIconic(h)), "restored by the running instance")
            self.assertTrue(wait(lambda: orb.user32.GetForegroundWindow() == h, 5), "focused")
            self.assertEqual(len(ours()), 1)
            orb.user32.PostMessageW(orb.user32.FindWindowW(tray, None), 0x0010, 0, 0)
            self.assertEqual(first.communicate(timeout=15)[0].count("LAUNCH"), 1)
        finally:
            first.kill()

    def test_launch_takes_over_from_one_that_is_quitting(self):
        k = aw.claim_instance(PORT, lambda: False)
        threading.Timer(1.0, lambda: aw.kernel32.CloseHandle(k)).start()
        h = aw.claim_instance(PORT, lambda: False, wait_s=10)
        self.assertTrue(h)
        aw.kernel32.CloseHandle(h)

    def test_second_window_from_elsewhere_is_closed(self):
        aw.open_or_focus(PORT, lambda: browser(URL))
        first = aw.find(PORT)
        o = orb.Orb(PORT, TITLE)
        o.watch_app()
        self.assertEqual(o.app, first)
        browser(URL)  # not through the guard
        self.assertTrue(wait(lambda: len(aw.find_all(PORT)) == 2, 60))
        o.one_window()
        self.assertTrue(wait(lambda: aw.find_all(PORT) == [first], 20))
        self.assertTrue(wait(lambda: orb.user32.GetForegroundWindow() == first, 5))

    def test_slow_console_never_piles_up_orb_cards(self):
        orb.subprocess = type("S", (), {"Popen": staticmethod(
            lambda a, **k: browser(next(x for x in a if x.startswith("--app="))[6:]))})
        self.addCleanup(setattr, orb, "subprocess", subprocess)
        o = orb.Orb(PORT, TITLE)
        DELAY["s"] = 12.0
        o.ensure()
        self.assertEqual(len(OPENED), 1)
        self.assertTrue(wait(o.pending, 60), "the unloaded card is recognised: " + repr([aw.title_of(h) for h in ours()]))
        o.launched -= 60  # a minute later, page still loading: the old code opened another here
        o.ensure()
        self.assertEqual(len(OPENED), 1)
        o.launched -= orb.CARD_WAIT_S  # given up: replaced, not joined
        DELAY["s"] = 0.0
        o.ensure()
        self.assertEqual(len(OPENED), 2)

        def settled():
            o.ensure()
            return o.hwnd and len(ours()) == 1
        self.assertTrue(wait(settled, 90), repr([aw.title_of(h) for h in ours()]))
        self.assertEqual(ours(), [o.hwnd])


if __name__ == "__main__":
    ctypes.windll.user32.AllowSetForegroundWindow(-1)
    unittest.main(verbosity=2)
