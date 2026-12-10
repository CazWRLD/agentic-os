"""Regression test for non-blocking Hermes startup: python scripts/test_startup_order.py"""
import queue
import threading
import time
import unittest

import agentic_os


class StartupOrder(unittest.TestCase):
    def test_gateway_start_is_backgrounded_and_only_starts_once(self):
        app = object.__new__(agentic_os.App)
        app.lock = threading.Lock()
        app.gateway_starting = False
        app.set_status = lambda *args, **kwargs: None
        entered = threading.Event()
        release = threading.Event()
        calls = []

        def slow_start():
            calls.append(threading.current_thread().name)
            entered.set()
            release.wait(5)

        app.start_gateway = slow_start
        try:
            started = time.monotonic()
            app.start_gateway_async()
            self.assertLess(time.monotonic() - started, 0.5)
            self.assertTrue(entered.wait(2), "gateway launch worker did not start")
            self.assertTrue(app.gateway_starting)
            app.start_gateway_async()
            self.assertEqual(len(calls), 1, "a second startup must not launch another gateway")
        finally:
            release.set()
        deadline = time.monotonic() + 2
        while app.gateway_starting and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertFalse(app.gateway_starting, "startup flag should clear when gateway start returns")
        self.assertEqual(len(calls), 1)


    def test_console_setup_continues_while_hermes_is_still_starting(self):
        app = object.__new__(agentic_os.App)
        app.lock = threading.RLock()
        app.gateway_starting = False
        app.gateway_on = True
        app.background = True
        app.job_active = False
        app.cmds = queue.Queue()
        app.stopping = threading.Event()
        app.set_status = lambda *args, **kwargs: None
        entered = threading.Event()
        release = threading.Event()
        console_checked = threading.Event()

        def slow_gateway():
            entered.set()
            release.wait(5)

        app.start_gateway = slow_gateway
        app.gateway_up = lambda: False
        app.hermes_updating = lambda: False
        app.ensure_console = lambda: (console_checked.set(), app.stopping.set())
        app.ensure_orb = lambda: None
        app.check_model = lambda: None
        app.heartbeat = lambda: None
        app.poll_requests = lambda: None
        try:
            app.supervise()
            self.assertTrue(entered.is_set(), "Hermes start worker should have launched")
            self.assertTrue(console_checked.is_set(), "Console setup must not wait for Hermes")
            self.assertTrue(app.gateway_starting, "Hermes is still starting in the background")
        finally:
            release.set()


if __name__ == "__main__":
    unittest.main()
