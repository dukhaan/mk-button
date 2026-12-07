"""Tes aturan perbandingan audit.py. Tidak butuh perangkat.

    python -m unittest test_audit
"""
import asyncio
import contextlib
import copy
import io
import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import audit
from audit import compare_config

BENCHMARK = json.loads((Path(__file__).parent / "examples/benchmark.example.json").read_text(encoding="utf-8"))
SINGLE, LONG = 0, 2  # di acuan contoh: single press off, long press on


class CompareTest(unittest.TestCase):
    def setUp(self):
        self.device = copy.deepcopy(BENCHMARK)

    def paths(self):
        active, ignored = compare_config(BENCHMARK, self.device)
        return [d[0] for d in active], [d[0] for d in ignored]

    def test_identical(self):
        self.assertEqual(self.paths(), ([], []))

    def test_content_of_disabled_slot_is_ignored(self):
        slot = self.device["alarmSlots"][SINGLE]
        slot["adv"]["txPowerDbm"] = 3
        slot["trigger"].update(enable=True, txPowerDbm=4)
        slot["notify"]["type"] = "led+buzzer"
        active, ignored = self.paths()
        self.assertEqual(active, [])
        self.assertEqual(len(ignored), 4)

    def test_enabling_a_slot_is_reported(self):
        slot = self.device["alarmSlots"][SINGLE]
        slot["adv"]["enable"] = True
        slot["trigger"]["enable"] = True
        slot["notify"]["type"] = "led"
        self.assertEqual(
            self.paths()[0],
            [
                "alarmSlots[single press].adv.enable",
                "alarmSlots[single press].trigger.enable",
                "alarmSlots[single press].notify.type",
            ],
        )

    def test_enabled_slot_is_compared(self):
        self.device["alarmSlots"][LONG]["trigger"]["durationS"] = 60
        self.assertEqual(self.paths()[0], ["alarmSlots[long press].trigger.durationS"])

    def test_disabling_a_slot_is_reported(self):
        self.device["alarmSlots"][LONG]["adv"]["enable"] = False
        self.assertEqual(self.paths()[0], ["alarmSlots[long press].adv.enable"])

    def test_unused_channel_and_power_saving_off(self):
        self.device["dismissAlarm"]["led"]["time"] = 99
        self.device["settings"]["powerSaving"]["staticTimeS"] = 99
        active, ignored = self.paths()
        self.assertEqual(active, [])
        self.assertEqual(len(ignored), 2)


class NamesTest(unittest.TestCase):
    def test_range_keeps_leading_zeros(self):
        self.assertEqual(audit.span("0009", "0011"), ["0009", "0010", "0011"])


class SeveralUnitsTest(unittest.TestCase):
    """Beberapa unit belum muncul sekaligus, lalu sebagian menyusul setelah ditekan."""

    def test_alert_lists_all_missing_and_shrinks(self):
        appears_after = {"0001": 0.1, "0002": 2.5, "0003": 2.5}  # 0004 tidak pernah muncul
        alerts, checking, peak = [], set(), [0]

        class FakeScanner:
            def __init__(self, callback):
                self.callback = callback

            async def __aenter__(self):
                async def advertise(name, delay):
                    await asyncio.sleep(delay)
                    while True:
                        device = SimpleNamespace(name=name, address=f"mac-{name}")
                        self.callback(device, SimpleNamespace(local_name=name))
                        await asyncio.sleep(0.2)

                self.tasks = [asyncio.create_task(advertise(*item)) for item in appears_after.items()]

            async def __aexit__(self, *_):
                for task in self.tasks:
                    task.cancel()

        async def fake_audit(name, *_):
            checking.add(name)
            peak[0] = max(peak[0], len(checking))
            await asyncio.sleep(0.5)
            checking.discard(name)
            return {"diffs": [], "batteryMv": 3000, "batteryPercent": 100}

        original_ask = audit.Status.ask_press
        states = {}
        original_set = audit.Status.set

        def record_alert(self, overdue):
            if overdue != self.asked:
                alerts.append(sorted(overdue))
            original_ask(self, overdue)

        def record_state(self, name, state, **info):
            states.setdefault(name, []).append(state)
            original_set(self, name, state, **info)

        args = SimpleNamespace(parallel=3, retries=0, scan=4, alert=1, no_window=True)
        with mock.patch.object(audit, "BleakScanner", FakeScanner), mock.patch.object(
            audit, "audit_one", fake_audit
        ), mock.patch.object(audit.Status, "ask_press", record_alert), mock.patch.object(
            audit.Status, "set", record_state
        ), contextlib.redirect_stdout(io.StringIO()):
            results, _ = asyncio.run(audit.run(args, ["0001", "0002", "0003", "0004"], "x", {}))

        self.assertEqual(alerts[0], ["0002", "0003", "0004"])
        self.assertIn(["0004"], alerts)
        self.assertEqual([n for n, r in results.items() if "error" not in r], ["0001", "0002", "0003"])
        self.assertEqual(results["0004"]["error"], "tidak ditemukan")
        self.assertEqual(states["0002"], ["tekan", "antre", "cek", "sama"])
        self.assertEqual(states["0004"], ["tekan", "gagal"])
        self.assertGreaterEqual(peak[0], 2, "unit yang menyusul harus dicek bersamaan")


if __name__ == "__main__":
    unittest.main()
