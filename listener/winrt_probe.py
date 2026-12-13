"""Phase 1 probe: talk to the food scale through the Windows Bluetooth API directly, bypassing
bleak's full GATT discovery (which hangs on this scale; the iPhone lists its services fine).

Asks only for service 0x1910 and, per Microsoft's guidance, retries in CACHED mode whenever a
GattServicesChanged event arrives mid-discovery. Then subscribes to 0x2C12 and prints readings
with read_food.py's decoder.

Usage (from the repo root; scale on, no phone connected to it):
    .\\.venv\\Scripts\\python.exe listener\\winrt_probe.py
"""

from __future__ import annotations

import asyncio
import sys
import time
import uuid
from pathlib import Path

from bleak import BleakScanner
from winrt.windows.devices.bluetooth import BluetoothCacheMode, BluetoothLEDevice
from winrt.windows.devices.bluetooth.genericattributeprofile import (
    GattClientCharacteristicConfigurationDescriptorValue as Cccd,
    GattCommunicationStatus,
    GattSession,
)

sys.path.insert(0, str(Path(__file__).resolve().parent))
from read_food import NAME, Reader  # noqa: E402

SERVICE = uuid.UUID("00001910-0000-1000-8000-00805f9b34fb")
NOTIFY = uuid.UUID("00002c12-0000-1000-8000-00805f9b34fb")
T0 = time.monotonic()


def log(msg: str) -> None:
    print(f"[{time.monotonic() - T0:6.1f}s] {msg}", flush=True)


async def get_service(device: BluetoothLEDevice, changed: asyncio.Event):
    modes = [BluetoothCacheMode.UNCACHED, BluetoothCacheMode.CACHED, BluetoothCacheMode.UNCACHED,
             BluetoothCacheMode.CACHED, BluetoothCacheMode.CACHED]
    for attempt, mode in enumerate(modes, 1):
        changed.clear()
        log(f"get service 1910, attempt {attempt}, mode {mode.name}")
        op = asyncio.ensure_future(device.get_gatt_services_for_uuid_with_cache_mode_async(SERVICE, mode))
        waiter = asyncio.ensure_future(changed.wait())
        done, _ = await asyncio.wait([op, waiter], timeout=12, return_when=asyncio.FIRST_COMPLETED)
        if op in done:
            waiter.cancel()
            result = op.result()
            log(f"  status {GattCommunicationStatus(result.status).name}, {len(result.services)} service(s)")
            if result.status == GattCommunicationStatus.SUCCESS and len(result.services):
                return result.services[0]
        else:
            log("  services changed mid-discovery" if waiter in done else "  timed out after 12 s")
            op.cancel()
            waiter.cancel()
        await asyncio.sleep(1)
    return None


async def main() -> None:
    log(f"looking for '{NAME}'")
    found = await BleakScanner.find_device_by_name(NAME, timeout=30)
    if not found:
        raise SystemExit("Food scale not found. Turn it on and run again.")
    device = await BluetoothLEDevice.from_bluetooth_address_async(int(found.address.replace(":", ""), 16))
    loop = asyncio.get_running_loop()
    changed = asyncio.Event()
    device.add_gatt_services_changed(lambda _d, _a: loop.call_soon_threadsafe(changed.set))
    device.add_connection_status_changed(lambda d, _a: loop.call_soon_threadsafe(log, f"connection status: {d.connection_status}"))

    session = await GattSession.from_device_id_async(device.bluetooth_device_id)
    session.maintain_connection = True
    log("session opened, maintain_connection on")

    service = await get_service(device, changed)
    if service is None:
        log("could not get service 1910")
        return
    chars = await service.get_characteristics_for_uuid_with_cache_mode_async(NOTIFY, BluetoothCacheMode.UNCACHED)
    log(f"2C12 lookup: {GattCommunicationStatus(chars.status).name}, {len(chars.characteristics)} found")
    if not len(chars.characteristics):
        return
    char = chars.characteristics[0]
    reader = Reader(raw=True)
    char.add_value_changed(lambda _c, args: loop.call_soon_threadsafe(
        reader.on_notify, None, bytearray(args.characteristic_value)))
    status = await char.write_client_characteristic_configuration_descriptor_async(Cccd.NOTIFY)
    log(f"enable notify: {GattCommunicationStatus(status).name}. Listening 40 s, put food on the scale.")
    await asyncio.sleep(40)
    session.maintain_connection = False
    session.close()
    device.close()


if __name__ == "__main__":
    asyncio.run(main())
