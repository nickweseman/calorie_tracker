"""Phase 1: read weigh-ins from the Etekcity body scale (ESF-551) with etekcity-esf551-ble.

Usage (from the repo root):
    .\\.venv\\Scripts\\python.exe listener\\read_body.py          # runs 5 minutes
    .\\.venv\\Scripts\\python.exe listener\\read_body.py -t 600

Step on the scale and stay on until the display locks. The library connects when the scale
wakes and reports the final (stable) reading only. Readings are also appended to
captures/body-readings.jsonl (git-ignored).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
from datetime import datetime
from pathlib import Path

from bleak import BleakScanner
from etekcity_esf551_ble import SCALE_CLASSES, ScaleData, ScaleModel, detect_model

CAPTURES = Path(__file__).resolve().parent.parent / "captures"
KG_TO_LB = 2.2046226218


async def find_scale(seconds: float) -> tuple[str, ScaleModel]:
    print(f"Looking for the body scale for up to {seconds:.0f} s. Step on it to wake it.")
    found: dict[str, ScaleModel] = {}

    def match(device, adv) -> bool:
        model = detect_model(adv.local_name or device.name, adv.manufacturer_data, device.address)
        if model:
            found[device.address] = model
        return model is not None

    device = await BleakScanner.find_device_by_filter(match, timeout=seconds)
    if device is None:
        raise SystemExit("Body scale not found. Wake it (step on it) and run again.")
    return device.address, found[device.address]


def on_reading(data: ScaleData) -> None:
    m = data.measurements
    kg = m.get("weight")
    now = datetime.now()
    line = f"{now:%H:%M:%S}  "
    if isinstance(kg, (int, float)):
        line += f"{kg * KG_TO_LB:7.1f} lb  ({kg:.2f} kg)"
    extras = {k: v for k, v in m.items() if k != "weight"}
    if extras:
        line += "  " + ", ".join(f"{k}={v}" for k, v in extras.items())
    print(line, flush=True)

    CAPTURES.mkdir(exist_ok=True)
    with (CAPTURES / "body-readings.jsonl").open("a", encoding="utf-8") as f:
        f.write(
            json.dumps(
                {
                    "time": now.isoformat(timespec="seconds"),
                    "hw": data.hw_version,
                    "sw": data.sw_version,
                    "display_unit": str(data.display_unit),
                    "measurements": m,
                }
            )
            + "\n"
        )


async def run(minutes_seconds: float, find_seconds: float) -> None:
    address, model = await find_scale(find_seconds)
    print(f"Found {model.value}. Listening for {minutes_seconds:.0f} s; step on the scale (Ctrl+C to stop).")
    # display_unit is left alone, so the scale keeps whatever unit it shows now.
    scale = SCALE_CLASSES[model](address, on_reading)
    await scale.async_start()
    try:
        await asyncio.sleep(minutes_seconds)
    finally:
        await scale.async_stop()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-t", "--time", type=float, default=300, help="seconds to listen (default 300)")
    ap.add_argument("--find", type=float, default=60, help="seconds to look for the scale (default 60)")
    ap.add_argument("-v", "--verbose", action="store_true", help="show the library's debug log")
    args = ap.parse_args()
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.WARNING, format="%(asctime)s %(name)s %(message)s")
    try:
        asyncio.run(run(args.time, args.find))
    except KeyboardInterrupt:
        print("Stopped.")


if __name__ == "__main__":
    main()
