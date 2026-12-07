"""Bandingkan setting banyak MK Button (BXP-B-D) dengan satu JSON acuan. Hanya membaca.

    python audit.py 0161 0180 --benchmark backup/acuan.json

Password ditanyakan saat dijalankan, atau diambil dari environment variable MK_PASSWORD.
Protokolnya sama dengan public/protocol.js.
"""
import argparse
import asyncio
import copy
import getpass
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

from bleak import BleakClient, BleakScanner

uuid = "0000{}-0000-1000-8000-00805f9b34fb".format
CHAR_PARAMS = uuid("aa01")
CHAR_PASSWORD = uuid("aa07")

VERIFY, PASSWORD = 0x23, 0x55
PASSWORD_KEYS = {VERIFY, PASSWORD}
NOTIFY = {0: "silent", 1: "led", 3: "buzzer", 5: "led+buzzer"}
FRAMES = {0: "alarm info", 1: "uid", 2: "ibeacon"}
SLOTS = ["single press", "double press", "long press", "abnormal inactivity"]
SECTIONS = ["quickSwitch", "alarmSlots", "dismissAlarm", "remoteReminder", "settings"]


class PasswordError(Exception):
    pass


def u16(b, i=0):
    return b[i] << 8 | b[i + 1]


def i8(x):
    return x - 256 if x > 127 else x


def text(b):
    return bytes(b).decode("utf-8", "replace").strip("\0 ")


class Button:
    def __init__(self, client):
        self.client = client
        self.pending = None  # (key, future)

    async def start(self):
        for char in (CHAR_PARAMS, CHAR_PASSWORD):
            await self.client.start_notify(char, self._receive)

    def _receive(self, _, data):
        if self.pending and len(data) >= 4 and data[0] == 0xEB and data[2] == self.pending[0]:
            future = self.pending[1]
            if not future.done():
                future.set_result(bytes(data[4 : 4 + data[3]]))

    async def _send(self, flag, key, payload=()):
        # Penjaga baca-saja: satu-satunya perintah tulis yang diizinkan adalah login.
        assert flag == 0 or key == PASSWORD, "audit tidak boleh menulis konfigurasi"
        char = CHAR_PASSWORD if key in PASSWORD_KEYS else CHAR_PARAMS
        future = asyncio.get_running_loop().create_future()
        self.pending = (key, future)
        with_response = "write" in self.client.services.get_characteristic(char).properties
        await self.client.write_gatt_char(char, bytes([0xEA, flag, key, len(payload), *payload]), response=with_response)
        try:
            return await asyncio.wait_for(future, 5)
        except asyncio.TimeoutError:
            raise TimeoutError(f"tidak ada balasan untuk key 0x{key:02x}") from None

    async def read(self, key, length=1, *payload):
        data = await self._send(0, key, payload)
        if len(data) < length:
            raise ValueError(f"balasan key 0x{key:02x} terlalu pendek")
        return data

    async def login(self, password):
        if (await self.read(VERIFY))[0] != 1:
            return
        if (await self._send(1, PASSWORD, password.encode()))[:1] != b"\xaa":
            raise PasswordError("password salah")


async def read_config(button):
    r = button.read

    async def flag(key):
        return (await r(key))[0] == 1

    async def notify(key, *slot):
        offset = len(slot)  # balasan per slot diawali nomor slot
        data = await r(key, 4 + offset, *slot)
        return {"time": u16(data, offset), "interval": u16(data, offset + 2)}

    quick = {
        "connectable": await flag(0x22),
        "passwordVerification": await flag(VERIFY),
        "resetByButton": await flag(0x31),
        "scanResponse": await flag(0x2F),
        "dismissByButton": await flag(0x42),
    }

    slots = []
    for i, name in enumerate(SLOTS):
        adv = await r(0x34, 6, i)
        trigger = await r(0x35, 8, i)
        frame = (await r(0x33, 2, i))[1]
        entry = {"slot": name}
        if i == 3:
            entry["inactivityS"] = u16(await r(0x38, 2))
        entry["adv"] = {
            "enable": adv[1] == 1,
            "frameType": FRAMES.get(frame, frame),
            "intervalMs": u16(adv, 3),
            "rangingDbm": i8(adv[2]),
            "txPowerDbm": i8(adv[5]),
        }
        entry["trigger"] = {
            "enable": trigger[1] == 1,
            "advBeforeTrigger": (await r(0x36, 2, i))[1] == 1,
            "durationS": u16(trigger, 6),
            "intervalMs": u16(trigger, 3),
            "txPowerDbm": i8(trigger[5]),
        }
        kind = (await r(0x37, 2, i))[1]
        entry["notify"] = {"type": NOTIFY.get(kind, kind), "led": await notify(0x3B, i), "buzzer": await notify(0x3D, i)}
        slots.append(entry)

    kind = (await r(0x46))[0]
    axis = await r(0x21, 4)
    return {
        "quickSwitch": quick,
        "alarmSlots": slots,
        "dismissAlarm": {"type": NOTIFY.get(kind, kind), "led": await notify(0x43), "buzzer": await notify(0x45)},
        "remoteReminder": {"led": await notify(0x3E), "buzzer": await notify(0x40)},
        "settings": {
            "effectiveClickIntervalMs": u16(await r(0x25, 2)),
            "powerSaving": {"enable": await flag(0x39), "staticTimeS": u16(await r(0x3A, 2))},
            "accelerometer": {
                "fullScale": ["2g", "4g", "8g", "16g"][axis[1]],
                "samplingRate": ["1Hz", "10Hz", "25Hz", "50Hz", "100Hz"][axis[0]],
                "motionThreshold": u16(axis, 2),
            },
        },
    }


def compare(expected, actual, path, out):
    """Kumpulkan (lokasi, nilai acuan, nilai perangkat) untuk semua yang ada di acuan."""
    if isinstance(expected, dict):
        for key, value in expected.items():
            compare(value, (actual or {}).get(key), f"{path}.{key}" if path else key, out)
    elif isinstance(expected, list):
        for i, value in enumerate(expected):
            label = value.get("slot", i) if isinstance(value, dict) else i
            compare(value, actual[i] if actual and i < len(actual) else None, f"{path}[{label}]", out)
    elif expected != actual:
        out.append((path, expected, actual))
    return out


def active_only(benchmark, config):
    """Salinan acuan tanpa nilai yang tidak berjalan karena fiturnya off.

    Sebuah nilai hanya dibuang bila fiturnya off di acuan DAN di perangkat. Kalau salah satu
    sisi on, semuanya tetap dibandingkan.
    """
    expected = copy.deepcopy(benchmark)

    def both_off(a, b, key="enable"):
        return a.get(key) is False and b.get(key) is False

    def drop_unused_channels(a, b):
        types = f"{a.get('type')}+{b.get('type')}"
        for channel in ("led", "buzzer"):
            if channel not in types:
                a.pop(channel, None)

    for slot, actual in zip(expected.get("alarmSlots", []), config["alarmSlots"]):
        if both_off(slot.get("adv", {}), actual["adv"]):
            # Saklar slot off: seluruh isi slot tidak berjalan.
            for key in list(slot):
                if key not in ("slot", "adv"):
                    del slot[key]
            slot["adv"] = {"enable": False}
        elif both_off(slot.get("trigger", {}), actual["trigger"]):
            slot["trigger"] = {"enable": False}
            slot.pop("notify", None)
            slot.pop("inactivityS", None)
        elif "notify" in slot:
            drop_unused_channels(slot["notify"], actual["notify"])

    if "dismissAlarm" in expected:
        drop_unused_channels(expected["dismissAlarm"], config["dismissAlarm"])

    power = expected.get("settings", {}).get("powerSaving")
    if power and both_off(power, config["settings"]["powerSaving"]):
        expected["settings"]["powerSaving"] = {"enable": False}
    return expected


def compare_config(benchmark, config):
    """Kembalikan (perbedaan yang berpengaruh, perbedaan pada fitur yang off)."""
    everything, active = [], []
    effective = active_only(benchmark, config)
    for section in SECTIONS:
        if section in benchmark:
            compare(benchmark[section], config[section], section, everything)
            compare(effective[section], config[section], section, active)
    return active, [d for d in everything if d not in active]


async def audit_one(name, device, password, benchmark):
    async with BleakClient(device, timeout=20) as client:
        button = Button(client)
        await button.start()
        await asyncio.sleep(0.5)
        await button.login(password)

        firmware_type = (await button.read(0x57))[0]
        if firmware_type != 1:
            raise ValueError(f"firmware tipe {firmware_type} belum didukung audit")
        info = {
            "type": "BXP-B-D" if "BXP-B-D" in text(await button.read(0x2C)) else "?",
            "firmwareType": firmware_type,
            "firmware": text(await button.read(0x2B)),
            "hardware": text(await button.read(0x2D)),
        }

        diffs = []
        for key in info:
            if key in benchmark.get("device", {}):
                compare(benchmark["device"][key], info[key], f"device.{key}", diffs)
        active, ignored = compare_config(benchmark, await read_config(button))
        diffs += active

        # Nama dan device ID memang beda per unit; yang dicek pola "0161" -> "000161".
        device_name = text(await button.read(0x51))
        device_id = (await button.read(0x50)).hex()
        if device_name != name:
            diffs.append(("identity.name", name, device_name))
        if device_id != name.zfill(6):
            diffs.append(("identity.deviceId", name.zfill(6), device_id))

        return {
            "diffs": diffs,
            "ignored": ignored,
            "batteryMv": u16(await button.read(0x4A, 2)),
            "batteryPercent": (await button.read(0x62))[0],
        }


class Finder:
    """Mencatat iklan BLE yang masuk selama scan terus berjalan."""

    FRESH = 10  # detik; iklan yang lebih lama dianggap sudah hilang

    def __init__(self, names):
        self.sightings = {name: {} for name in names}  # nama -> {mac: (device, waktu)}
        self.waiting = {}  # nama -> sejak kapan ditunggu

    def seen(self, device, adv):
        name = adv.local_name or device.name
        if name in self.sightings:
            self.sightings[name][device.address] = (device, time.monotonic())

    async def wait(self, name, timeout, after=0.0):
        """Tunggu iklan yang masih segar dan lebih baru dari `after`. Kosong bila tidak muncul."""
        started = time.monotonic()
        try:
            while True:
                now = time.monotonic()
                found = {m: d for m, (d, t) in self.sightings[name].items() if t > after and now - t <= self.FRESH}
                if found or now - started >= timeout:
                    return found
                self.waiting.setdefault(name, started)
                await asyncio.sleep(0.25)
        finally:
            self.waiting.pop(name, None)


class Status:
    """Status tiap unit: dicetak di terminal dan dikirim ke jendela status."""

    REPEAT = 15  # detik antar pengingat "klik tahan"

    def __init__(self, names, benchmark, window):
        self.states = {name: "mencari" for name in names}
        self.asked = set()
        self.last = 0.0
        self.window = None
        if window:
            script = Path(__file__).with_name("status_window.py")
            quiet = subprocess.DEVNULL
            try:
                self.window = subprocess.Popen(
                    [sys.executable, str(script)], stdin=subprocess.PIPE, stdout=quiet, stderr=quiet,
                    text=True, encoding="utf-8")
            except OSError as e:
                print(f"Jendela status tidak bisa dibuka: {e}", flush=True)
        self._send({"type": "start", "units": names, "benchmark": benchmark})

    def _send(self, message):
        if self.window:
            try:
                self.window.stdin.write(json.dumps(message) + "\n")
                self.window.stdin.flush()
            except OSError:  # jendela sudah ditutup; audit tetap jalan
                self.window = None

    def set(self, name, state, **info):
        self.states[name] = state
        self._send({"type": "unit", "name": name, "state": state, "note": "", **info})

    def ask_press(self, overdue):
        """Minta unit yang tidak kunjung muncul ditekan."""
        for name in overdue:
            if self.states[name] == "mencari":
                self.set(name, "tekan")
        now = time.monotonic()
        if overdue - self.asked or (overdue and now - self.last >= self.REPEAT):
            print(f"\a  >>> KLIK TAHAN (long press) unit {', '.join(sorted(overdue))}", flush=True)
            self.last = now
        self.asked = set(overdue)

    async def watch(self, finder, after):
        while True:
            now = time.monotonic()
            self.ask_press({name for name, since in finder.waiting.items() if now - since >= after})
            await asyncio.sleep(0.5)

    def close(self, seconds=None):
        # Jendela sengaja dibiarkan terbuka supaya hasilnya bisa dibaca.
        if seconds is not None:
            self._send({"type": "done", "seconds": round(seconds)})
        if self.window:
            try:
                self.window.stdin.close()
            except OSError:
                pass


async def run(args, names, password, benchmark):
    started = time.monotonic()
    finder = Finder(names)
    results = {}
    limit = asyncio.Semaphore(args.parallel)
    # Unit yang baru muncul setelah ditekan hanya beriklan sebentar, jadi tidak ikut antrean biasa.
    urgent = asyncio.Semaphore(args.parallel)
    wrong_password = asyncio.Event()

    async def attempt_all(name):
        after = 0.0
        for attempt in range(1, args.retries + 2):
            asked = time.monotonic()
            devices = await finder.wait(name, args.scan, after)
            if not devices:
                results.setdefault(name, {"error": "tidak ditemukan"})
                return
            if len(finder.sightings[name]) > 1:
                results[name] = {"error": f"nama ganda: {', '.join(finder.sightings[name])}"}
                return
            (mac, device), = devices.items()
            late = time.monotonic() - asked >= args.alert
            if late:
                print(f"  {name}  terdeteksi", flush=True)
            status.set(name, "antre", mac=mac)
            async with urgent if late else limit:
                # Password yang sama ditolak sekali, jangan dicoba ke perangkat berikutnya.
                if wrong_password.is_set():
                    results[name] = {"mac": mac, "error": "dilewati: password ditolak perangkat lain"}
                    return
                status.set(name, "cek", mac=mac)
                try:
                    results[name] = {"mac": mac, **await audit_one(name, device, password, benchmark)}
                    return
                except PasswordError as e:
                    wrong_password.set()
                    results[name] = {"mac": mac, "error": str(e)}
                    return
                except Exception as e:
                    results[name] = {"mac": mac, "error": str(e) or type(e).__name__}
                    after = time.monotonic()
                    print(f"  {name}  koneksi gagal, dicari lagi ({attempt}/{args.retries + 1})", flush=True)
                    status.set(name, "mencari", mac=mac, note=f"koneksi gagal, percobaan {attempt}")
            await asyncio.sleep(1)

    async def worker(name):
        await attempt_all(name)
        r = results[name]
        if "error" in r:
            status.set(name, "gagal", mac=r.get("mac", ""), note=r["error"])
            line = f"GAGAL ({r['error']})"
        else:
            state = "beda" if r["diffs"] else "sama"
            status.set(
                name, state, mac=r["mac"], battery=f"{r['batteryMv']} mV ({r['batteryPercent']}%)",
                diffs=[f"{path}: acuan={expected!r} perangkat={actual!r}" for path, expected, actual in r["diffs"]])
            line = f"{len(r['diffs'])} beda" if r["diffs"] else "sama"
        print(f"  {name}  {line}", flush=True)

    print(f"Mencari {len(names)} perangkat...", flush=True)
    label = Path(getattr(args, "benchmark", "-")).name
    status = Status(names, label, not args.no_window)
    finished = None
    try:
        async with BleakScanner(finder.seen):
            watcher = asyncio.create_task(status.watch(finder, args.alert))
            try:
                await asyncio.gather(*(worker(name) for name in names))
            finally:
                watcher.cancel()
        finished = time.monotonic() - started
    finally:
        status.close(finished)
    return {name: results[name] for name in names}, finished


def report(results, seconds):
    same = [n for n, r in results.items() if "error" not in r and not r["diffs"]]
    different = {n: r for n, r in results.items() if r.get("diffs")}
    failed = {n: r for n, r in results.items() if "error" in r}

    print(f"\n{'Nama':<6} {'MAC':<17} {'Baterai':<13} Hasil")
    for name, r in results.items():
        battery = f"{r['batteryMv']} mV {r['batteryPercent']}%" if "batteryMv" in r else "-"
        status = f"GAGAL: {r['error']}" if "error" in r else f"{len(r['diffs'])} BEDA" if r["diffs"] else "sama"
        print(f"{name:<6} {r.get('mac', '-'):<17} {battery:<13} {status}")

    for name, r in different.items():
        print(f"\n{name}:")
        for path, expected, actual in r["diffs"]:
            print(f"  {path}: acuan={expected!r} perangkat={actual!r}")

    print(f"\nSama: {len(same)}  Beda: {len(different)}  Gagal: {len(failed)}  ({seconds:.0f} detik)")


def span(first, last):
    """Nama berurutan dengan lebar yang sama: span("0009", "0011") -> 0009, 0010, 0011."""
    return [str(n).zfill(len(first)) for n in range(int(first), int(last) + 1)]


def main():
    parser = argparse.ArgumentParser(description="Audit setting MK Button terhadap JSON acuan (hanya membaca).")
    parser.add_argument("first", nargs="?", help="nama pertama, mis. 0161")
    parser.add_argument("last", nargs="?", help="nama terakhir, mis. 0180")
    parser.add_argument("--only", nargs="+", metavar="NAMA", help="unit tertentu, mis. --only 0202 0216")
    parser.add_argument("--benchmark", default="examples/benchmark.example.json", help="file JSON acuan")
    parser.add_argument("--parallel", type=int, default=3, help="jumlah koneksi sekaligus (default 3)")
    parser.add_argument("--retries", type=int, default=2)
    parser.add_argument("--scan", type=int, default=90, help="batas menunggu satu unit muncul, detik")
    parser.add_argument("--alert", type=int, default=10, help="minta unit ditekan setelah sekian detik")
    parser.add_argument("--no-window", action="store_true", help="tanpa jendela status, hanya teks")
    args = parser.parse_args()

    if bool(args.first) == bool(args.only):
        parser.error("isi rentang (0161 0180) atau --only, salah satu")
    names = list(dict.fromkeys(args.only)) if args.only else span(args.first, args.last or args.first)
    if not names:
        parser.error("rentang kosong")
    benchmark = json.loads(Path(args.benchmark).read_text(encoding="utf-8"))
    password = os.environ.get("MK_PASSWORD")
    if not password:
        if not sys.stdin.isatty():
            parser.error("set environment variable MK_PASSWORD (tidak ada terminal untuk bertanya)")
        password = getpass.getpass("Password perangkat: ")

    results, seconds = asyncio.run(run(args, names, password, benchmark))
    report(results, seconds)

    out = Path("audit-results")
    out.mkdir(exist_ok=True)
    path = out / f"audit-{names[0]}-{names[-1]}-{datetime.now():%Y%m%d-%H%M%S}.json"
    path.write_text(json.dumps({"benchmark": args.benchmark, "results": results}, indent=2), encoding="utf-8")
    print(f"Laporan: {path}")
    sys.exit(0 if all("error" not in r and not r["diffs"] for r in results.values()) else 1)


if __name__ == "__main__":
    main()
