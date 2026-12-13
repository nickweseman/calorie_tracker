"""Phase 1: scan for Bluetooth LE devices and pick out the Etekcity scales.

Usage (from the repo root):
    .\\.venv\\Scripts\\python.exe listener\\scan.py            # 30 s scan, scale candidates only
    .\\.venv\\Scripts\\python.exe listener\\scan.py -t 60 --all

Wake the scales first: step on the body scale, press the food scale's power button.
Every advertisement seen is also saved to captures/scan-<time>.json (git-ignored: it holds
device addresses).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from bleak import BleakScanner
from bleak.backends.device import BLEDevice
from bleak.backends.scanner import AdvertisementData
from etekcity_esf551_ble import (
    ETEKCITY_MANUFACTURER_ID,
    QN_MANUFACTURER_ID,
    detect_model,
    is_qn_frame,
)

CAPTURES = Path(__file__).resolve().parent.parent / "captures"

# Name hints for scales, including the food scale, which the body-scale library doesn't know.
NAME_HINT = re.compile(r"etekcity|esn|nutrition|scale|^qn-|esf|efs|fit-?8", re.I)
# 0xFFF0 is the service the Etekcity nutrition scales are reported to use.
FFF0 = "0000fff0-0000-1000-8000-00805f9b34fb"
# The user's food scale advertised this service in the 2026-12-13 scan.
NUTRITION_SERVICE = "00001910-0000-1000-8000-00805f9b34fb"


@dataclass
class Seen:
    address: str
    name: str | None = None
    rssi_best: int = -999
    rssi_last: int = -999
    count: int = 0
    manufacturer: dict[int, str] = field(default_factory=dict)
    service_uuids: set[str] = field(default_factory=set)
    service_data: dict[str, str] = field(default_factory=dict)
    model: str | None = None

    def reasons(self) -> list[str]:
        why = []
        if self.model:
            why.append(f"library detects {self.model}")
        if ETEKCITY_MANUFACTURER_ID in self.manufacturer:
            why.append("Etekcity manufacturer ID 1744")
        # 0xFFFF is a catch-all many vendors use; trust it only when the frame echoes this MAC.
        qn = self.manufacturer.get(QN_MANUFACTURER_ID)
        if qn and is_qn_frame(bytes.fromhex(qn), self.address):
            why.append("QN-platform scale frame (ID 65535, MAC echo valid)")
        if self.name and NAME_HINT.search(self.name):
            why.append(f"name '{self.name}'")
        if FFF0 in self.service_uuids:
            why.append("service 0xFFF0")
        if NUTRITION_SERVICE in self.service_uuids:
            why.append("service 0x1910 (Etekcity Nutrition Scale)")
        return why


def on_advert(seen: dict[str, Seen]):
    def callback(device: BLEDevice, adv: AdvertisementData) -> None:
        s = seen.setdefault(device.address, Seen(device.address))
        s.count += 1
        s.name = adv.local_name or device.name or s.name
        s.rssi_last = adv.rssi
        s.rssi_best = max(s.rssi_best, adv.rssi)
        for mid, data in adv.manufacturer_data.items():
            s.manufacturer[mid] = data.hex()
        s.service_uuids.update(u.lower() for u in adv.service_uuids)
        for uuid, data in adv.service_data.items():
            s.service_data[uuid.lower()] = data.hex()
        model = detect_model(s.name, adv.manufacturer_data, device.address)
        if model:
            s.model = model.value

    return callback


async def scan(seconds: float) -> dict[str, Seen]:
    seen: dict[str, Seen] = {}
    async with BleakScanner(on_advert(seen)):
        for left in range(int(seconds), 0, -5):
            print(f"  scanning... {left:>3} s left, {len(seen)} devices so far", flush=True)
            await asyncio.sleep(min(5, left))
    return seen


def show(s: Seen) -> None:
    print(f"\n* {s.name or '(no name)'}  [{s.address}]")
    print(f"  signal: best {s.rssi_best} dBm, last {s.rssi_last} dBm, {s.count} adverts")
    print(f"  why: {', '.join(s.reasons()) or '-'}")
    for mid, data in s.manufacturer.items():
        print(f"  manufacturer {mid} (0x{mid:04X}): {data}")
    if s.service_uuids:
        print(f"  services: {', '.join(sorted(s.service_uuids))}")
    for uuid, data in s.service_data.items():
        print(f"  service data {uuid}: {data}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-t", "--time", type=float, default=30, help="scan seconds (default 30)")
    ap.add_argument("--all", action="store_true", help="show every device, not just scale candidates")
    args = ap.parse_args()

    print(f"Scanning for {args.time:.0f} s. Wake both scales now.")
    seen = asyncio.run(scan(args.time))

    candidates = [s for s in seen.values() if s.reasons()]
    shown = list(seen.values()) if args.all else candidates
    shown.sort(key=lambda s: s.rssi_best, reverse=True)
    print(f"\n{len(seen)} devices seen, {len(candidates)} look like scales.")
    for s in shown:
        show(s)

    CAPTURES.mkdir(exist_ok=True)
    out = CAPTURES / f"scan-{datetime.now():%Y%m%d-%H%M%S}.json"
    out.write_text(
        json.dumps(
            [
                {**vars(s), "service_uuids": sorted(s.service_uuids), "reasons": s.reasons()}
                for s in sorted(seen.values(), key=lambda s: s.rssi_best, reverse=True)
            ],
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"\nSaved all adverts to {out}")


if __name__ == "__main__":
    main()
