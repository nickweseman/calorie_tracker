"""Phase 1: read live grams from the Etekcity nutrition (food) scale over BLE.

Protocol (reverse-engineered for the ESN00, https://github.com/hertzg/metekcity):
  service 0x1910; the scale notifies on characteristic 0x2C12.
  packet = FE EF C0 A2 | type | length | payload[length] | checksum
  checksum = (type + length + sum(payload)) & 0xFF
  type 0xD0 (measurement): sign (0 = +, 1 = -), value uint16 big-endian, unit, settled (0/1)
    grams are value / 10. Units: 0 g, 1 lb:oz, 2 mL water, 3 fl oz water, 4 mL milk,
    5 fl oz milk, 6 oz.
  Other types: D1 unit, D3 tare, D5 auto-off, E0 error, E4 item on scale.

Usage (from the repo root):
    .\\.venv\\Scripts\\python.exe listener\\read_food.py          # runs 5 minutes
    .\\.venv\\Scripts\\python.exe listener\\read_food.py --raw    # also print every packet

Turn the scale on first. Close the VeSync app on your phone: the scale accepts one connection.
Stable readings are appended to captures/food-readings.jsonl (git-ignored).
"""

from __future__ import annotations

import argparse
import asyncio
import json
from datetime import datetime
from pathlib import Path

from bleak import BleakClient, BleakScanner

CAPTURES = Path(__file__).resolve().parent.parent / "captures"
NAME = "Etekcity Nutrition Scale"
SERVICE = "00001910-0000-1000-8000-00805f9b34fb"
NOTIFY = "00002c12-0000-1000-8000-00805f9b34fb"
HEADER = bytes.fromhex("feefc0a2")
UNITS = {0: "g", 1: "lb:oz", 2: "mL", 3: "fl oz", 4: "mL milk", 5: "fl oz milk", 6: "oz"}
TYPES = {0xD0: "measurement", 0xD1: "unit", 0xD3: "tare", 0xD5: "auto-off", 0xE0: "error", 0xE4: "item"}


def split_packets(data: bytes) -> list[tuple[int, bytes, bool]]:
    """Split one notification into (type, payload, checksum_ok) packets."""
    packets = []
    i = data.find(HEADER)
    while i != -1 and i + 6 <= len(data):
        ptype, length = data[i + 4], data[i + 5]
        end = i + 6 + length
        if end >= len(data):
            break
        payload, checksum = data[i + 6 : end], data[end]
        packets.append((ptype, payload, (ptype + length + sum(payload)) & 0xFF == checksum))
        i = data.find(HEADER, end + 1)
    return packets


def parse_measurement(payload: bytes) -> dict | None:
    if len(payload) < 5:
        return None
    sign = -1 if payload[0] == 1 else 1
    raw = sign * int.from_bytes(payload[1:3], "big")
    unit = UNITS.get(payload[3], f"unit {payload[3]}")
    return {"raw": raw, "value": raw / 10, "unit": unit, "settled": payload[4] == 1}


class Reader:
    def __init__(self, raw: bool) -> None:
        self.raw = raw
        self.last: tuple | None = None
        self.last_stable: tuple | None = None

    def on_notify(self, _char, data: bytearray) -> None:
        data = bytes(data)
        now = datetime.now()
        if self.raw:
            print(f"  raw {data.hex(' ')}")
        packets = split_packets(data)
        if not packets:
            print(f"{now:%H:%M:%S}  unrecognized: {data.hex(' ')}")
        for ptype, payload, ok in packets:
            if not ok:
                print(f"{now:%H:%M:%S}  bad checksum: {data.hex(' ')}")
                continue
            if ptype != 0xD0:
                print(f"{now:%H:%M:%S}  {TYPES.get(ptype, f'type 0x{ptype:02X}')}: {payload.hex(' ')}")
                continue
            m = parse_measurement(payload)
            if m is None:
                print(f"{now:%H:%M:%S}  short measurement: {payload.hex(' ')}")
                continue
            key = (m["raw"], m["unit"], m["settled"])
            if key == self.last:
                continue  # the scale repeats packets constantly; print changes only
            self.last = key
            state = "STABLE" if m["settled"] else "settling"
            print(f"{now:%H:%M:%S}  {m['value']:8.1f} {m['unit']:<5} {state}", flush=True)
            if m["settled"] and key != self.last_stable:
                self.last_stable = key
                CAPTURES.mkdir(exist_ok=True)
                with (CAPTURES / "food-readings.jsonl").open("a", encoding="utf-8") as f:
                    f.write(json.dumps({"time": now.isoformat(timespec="seconds"), **m}) + "\n")


async def run(seconds: float, find_seconds: float, raw: bool) -> None:
    print(f"Looking for '{NAME}' for up to {find_seconds:.0f} s. Turn the scale on.")
    device = await BleakScanner.find_device_by_filter(
        lambda d, adv: (adv.local_name or d.name) == NAME or SERVICE in [u.lower() for u in adv.service_uuids],
        timeout=find_seconds,
    )
    if device is None:
        raise SystemExit("Food scale not found. Turn it on (and close VeSync on the phone) and run again.")

    reader = Reader(raw)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + seconds
    while loop.time() < deadline:
        disconnected = asyncio.Event()
        try:
            async with BleakClient(device, disconnected_callback=lambda _c: disconnected.set()) as client:
                print("Connected. GATT services:")
                for service in client.services:
                    print(f"  service {service.uuid}")
                    for char in service.characteristics:
                        print(f"    {char.uuid}  [{', '.join(char.properties)}]")
                await client.start_notify(NOTIFY, reader.on_notify)
                print(f"Listening for {deadline - loop.time():.0f} s. Put food on the scale (Ctrl+C to stop).")
                try:
                    await asyncio.wait_for(disconnected.wait(), timeout=max(0, deadline - loop.time()))
                    print("Scale disconnected (turned off?). Waiting for it to come back...")
                except asyncio.TimeoutError:
                    return
        except Exception as ex:  # bleak raises several types on a failed connect
            print(f"Connect failed: {ex!r}. Retrying...")
        await asyncio.sleep(2)
        found = await BleakScanner.find_device_by_address(device.address, timeout=min(30, max(1, deadline - loop.time())))
        if found:
            device = found


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-t", "--time", type=float, default=300, help="seconds to listen (default 300)")
    ap.add_argument("--find", type=float, default=60, help="seconds to look for the scale (default 60)")
    ap.add_argument("--raw", action="store_true", help="print every notification as hex")
    args = ap.parse_args()
    try:
        asyncio.run(run(args.time, args.find, args.raw))
    except KeyboardInterrupt:
        print("Stopped.")


if __name__ == "__main__":
    main()
