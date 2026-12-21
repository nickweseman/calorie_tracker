"""Phase 7: persistent Bluetooth body-scale listener for Body Tracker.

Listens for the Etekcity body scale (ESF-551 and other etekcity-esf551-ble
models) over BLE, deduplicates rapid repeat deliveries, and posts final stable
weigh-ins to POST /v1/scale/reading with origin='scale'.

Usage (from the repo root):
    .\\.venv\\Scripts\\python.exe listener\\body_scale_service.py
    .\\.venv\\Scripts\\python.exe listener\\body_scale_service.py --dry-run
    .\\.venv\\Scripts\\python.exe listener\\body_scale_service.py --once

Configuration via environment variables or repo-root .env:
    SCALE_API_URL      Base URL of Body Tracker (default: http://127.0.0.1:3000)
    SCALE_API_KEY      Secret phrase from Settings -> Secret phrases
    SCALE_BLE_ADDRESS  Optional MAC address (auto-discovered and cached if unset)
    SCALE_BLE_MODEL    Optional model name (default: ESF-551 when address is set)
    CAPTURES_DIR       Optional directory for heartbeat/device cache/queues (default: <repo>/captures)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import signal
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from bleak import BleakScanner
from etekcity_esf551_ble import SCALE_CLASSES, ScaleData, ScaleModel, detect_model

REPO_ROOT = Path(__file__).resolve().parent.parent
CAPTURES = REPO_ROOT / "captures"
DEVICE_CACHE = CAPTURES / "scale-device.json"
PENDING_QUEUE = CAPTURES / "pending-readings.jsonl"
DEAD_LETTER = CAPTURES / "dead-letter-readings.jsonl"
HEARTBEAT_FILE = CAPTURES / "scale-heartbeat.json"
RAW_LOG = CAPTURES / "body-readings.jsonl"


def configure_captures_dir(captures_dir: Path | str | None = None) -> Path:
    """Resolve and update module-level capture/state paths from arg or CAPTURES_DIR env."""
    global CAPTURES, DEVICE_CACHE, PENDING_QUEUE, DEAD_LETTER, HEARTBEAT_FILE, RAW_LOG
    raw = str(captures_dir).strip() if captures_dir is not None else os.environ.get("CAPTURES_DIR", "").strip()
    target = Path(raw) if raw else (REPO_ROOT / "captures")
    CAPTURES = target
    DEVICE_CACHE = CAPTURES / "scale-device.json"
    PENDING_QUEUE = CAPTURES / "pending-readings.jsonl"
    DEAD_LETTER = CAPTURES / "dead-letter-readings.jsonl"
    HEARTBEAT_FILE = CAPTURES / "scale-heartbeat.json"
    RAW_LOG = CAPTURES / "body-readings.jsonl"
    return CAPTURES

KG_TO_LB = 2.2046226218
DEFAULT_MIN_LB = 140.0
DEFAULT_MAX_LB = 210.0
DEDUPE_WINDOW_SEC = 300.0
DEDUPE_KG_TOLERANCE = 0.05
DEDUPE_IMPEDANCE_TOLERANCE = 2.0
SCANNER_REFRESH_SEC = 30 * 60
PENDING_FLUSH_INTERVAL_SEC = 30.0
HTTP_TIMEOUT_SEC = 15.0
MAX_PENDING_QUEUE = 200
REDISCOVER_AFTER_ERRORS = 3

log = logging.getLogger("body_scale_service")


def load_dotenv(path: Path) -> None:
    """Load simple KEY=VALUE lines from .env without overriding existing env vars."""
    if not path.is_file():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


@dataclass
class LastSent:
    weight_kg: float
    impedance_ohm: float | None
    monotonic_ts: float


def build_reading_payload(data: ScaleData, model: ScaleModel, now: datetime | None = None) -> dict[str, Any] | None:
    """Convert etekcity-esf551-ble ScaleData into a POST /v1/scale/reading payload."""
    measurements = data.measurements or {}
    weight_kg = measurements.get("weight")
    if not isinstance(weight_kg, (int, float)) or weight_kg < 20 or weight_kg > 400:
        return None

    ts = (now or datetime.now().astimezone()).isoformat(timespec="seconds")
    impedance = measurements.get("impedance")
    impedance_ohm = (
        round(float(impedance), 1)
        if isinstance(impedance, (int, float)) and 50 <= float(impedance) <= 2500
        else None
    )

    extras: dict[str, float] = {}
    for k, v in measurements.items():
        if k in ("weight", "impedance"):
            continue
        if isinstance(v, (int, float)):
            extras[str(k)] = round(float(v), 3)

    payload: dict[str, Any] = {
        "weightKg": round(float(weight_kg), 3),
        "measuredAt": ts,
        "stable": True,
        "scaleModel": model.value,
    }
    if impedance_ohm is not None:
        payload["impedanceOhm"] = impedance_ohm
    if extras:
        payload["bodyComposition"] = extras
    if data.hw_version:
        payload["hwVersion"] = str(data.hw_version)
    if data.sw_version:
        payload["swVersion"] = str(data.sw_version)
    return payload


def is_duplicate(prev: LastSent | None, weight_kg: float, impedance_ohm: float | None, now_mono: float) -> bool:
    if prev is None:
        return False
    if (now_mono - prev.monotonic_ts) > DEDUPE_WINDOW_SEC:
        return False
    if abs(prev.weight_kg - weight_kg) > DEDUPE_KG_TOLERANCE:
        return False
    if prev.impedance_ohm is None and impedance_ohm is None:
        return True
    if prev.impedance_ohm is not None and impedance_ohm is not None:
        return abs(prev.impedance_ohm - impedance_ohm) <= DEDUPE_IMPEDANCE_TOLERANCE
    return False


def atomic_write_text(path: Path, text: str) -> None:
    CAPTURES.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def write_heartbeat(status: str = "ok", last_error: str | None = None) -> None:
    try:
        payload: dict[str, Any] = {
            "updatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
            "status": status,
        }
        if last_error:
            payload["lastError"] = last_error[:300]
        atomic_write_text(HEARTBEAT_FILE, json.dumps(payload, indent=2) + "\n")
    except Exception:
        pass


def post_reading(api_url: str, api_key: str, payload: dict[str, Any]) -> tuple[bool, bool, str]:
    """Synchronously POST one reading to Body Tracker. Returns (ok, permanent_4xx, detail)."""
    url = f"{api_url.rstrip('/')}/v1/scale/reading"
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-API-Key": api_key,
            "User-Agent": "BodyTracker-ScaleListener/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_SEC) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            if 200 <= resp.status < 300:
                return True, False, raw
            return False, False, f"HTTP {resp.status}: {raw}"
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")
        permanent = 400 <= err.code < 500 and err.code not in (408, 429)
        return False, permanent, f"HTTP {err.code}: {detail}"
    except Exception as exc:
        return False, False, str(exc)


def append_dead_letter(payload: dict[str, Any], reason: str) -> None:
    CAPTURES.mkdir(parents=True, exist_ok=True)
    with DEAD_LETTER.open("a", encoding="utf-8") as f:
        f.write(
            json.dumps(
                {
                    "time": datetime.now().astimezone().isoformat(timespec="seconds"),
                    "reason": reason,
                    "payload": payload,
                }
            )
            + "\n"
        )


def enqueue_pending(payload: dict[str, Any]) -> None:
    CAPTURES.mkdir(parents=True, exist_ok=True)
    lines: list[str] = []
    if PENDING_QUEUE.is_file():
        lines = [ln.strip() for ln in PENDING_QUEUE.read_text(encoding="utf-8").splitlines() if ln.strip()]
    lines.append(json.dumps(payload))
    if len(lines) > MAX_PENDING_QUEUE:
        lines = lines[-MAX_PENDING_QUEUE:]
    atomic_write_text(PENDING_QUEUE, "\n".join(lines) + "\n")


def flush_pending(api_url: str, api_key: str) -> int:
    """Retry any queued readings from captures/pending-readings.jsonl. Returns count sent."""
    if not PENDING_QUEUE.is_file():
        return 0
    lines = [ln.strip() for ln in PENDING_QUEUE.read_text(encoding="utf-8").splitlines() if ln.strip()]
    if not lines:
        return 0

    remaining: list[str] = []
    sent = 0
    for idx, line in enumerate(lines):
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            append_dead_letter({"raw": line}, "malformed_json")
            continue
        ok, permanent, detail = post_reading(api_url, api_key, payload)
        if ok:
            sent += 1
            log.info("Flushed queued reading (%.1f lb): %s", payload["weightKg"] * KG_TO_LB, detail)
        elif permanent:
            log.error("Permanent 4xx flushing queued reading (%s); moving to dead-letter", detail)
            append_dead_letter(payload, detail)
        else:
            log.warning("Still unable to flush queued reading: %s", detail)
            remaining.extend(lines[idx:])
            break

    if remaining:
        atomic_write_text(PENDING_QUEUE, "\n".join(remaining) + "\n")
    else:
        PENDING_QUEUE.unlink(missing_ok=True)
    return sent


def load_cached_device() -> tuple[str, ScaleModel] | None:
    if not DEVICE_CACHE.is_file():
        return None
    try:
        data = json.loads(DEVICE_CACHE.read_text(encoding="utf-8"))
        address = data.get("address")
        model_val = data.get("model")
        if isinstance(address, str) and address and isinstance(model_val, str):
            return address, ScaleModel(model_val)
    except Exception as exc:
        log.warning("Ignoring corrupt device cache %s: %s", DEVICE_CACHE, exc)
    return None


def save_cached_device(address: str, model: ScaleModel) -> None:
    CAPTURES.mkdir(parents=True, exist_ok=True)
    DEVICE_CACHE.write_text(
        json.dumps({"address": address, "model": model.value}, indent=2) + "\n",
        encoding="utf-8",
    )


def resolve_configured_device() -> tuple[str, ScaleModel] | None:
    addr = os.environ.get("SCALE_BLE_ADDRESS", "").strip()
    if addr:
        model_raw = os.environ.get("SCALE_BLE_MODEL", ScaleModel.ESF551.value).strip()
        try:
            model = ScaleModel(model_raw)
        except ValueError:
            log.warning("Unknown SCALE_BLE_MODEL=%r; defaulting to %s", model_raw, ScaleModel.ESF551.value)
            model = ScaleModel.ESF551
        return addr, model
    return load_cached_device()


async def discover_scale(stop_event: asyncio.Event, burst_sec: float = 30.0) -> tuple[str, ScaleModel] | None:
    """Continuously scan in quiet bursts until an Etekcity body scale wakes up."""
    log.info("Scanning for Etekcity body scale (step on it to wake it)...")
    while not stop_event.is_set():
        found: dict[str, ScaleModel] = {}

        def match(device: Any, adv: Any) -> bool:
            model = detect_model(adv.local_name or device.name, adv.manufacturer_data, device.address)
            if model is not None:
                found[device.address] = model
            return model is not None

        try:
            device = await BleakScanner.find_device_by_filter(match, timeout=burst_sec)
        except Exception as exc:
            log.warning("BLE scan error: %s; retrying in 5 s", exc)
            await wait_or_stop(stop_event, 5.0)
            continue

        if device is not None and device.address in found:
            model = found[device.address]
            save_cached_device(device.address, model)
            log.info("Discovered body scale model=%s (cached locally)", model.value)
            return device.address, model

        await wait_or_stop(stop_event, 2.0)
    return None


async def wait_or_stop(stop_event: asyncio.Event, seconds: float) -> None:
    try:
        await asyncio.wait_for(stop_event.wait(), timeout=seconds)
    except asyncio.TimeoutError:
        pass


def append_raw_capture(data: ScaleData) -> None:
    CAPTURES.mkdir(parents=True, exist_ok=True)
    with RAW_LOG.open("a", encoding="utf-8") as f:
        f.write(
            json.dumps(
                {
                    "time": datetime.now().astimezone().isoformat(timespec="seconds"),
                    "hw": data.hw_version,
                    "sw": data.sw_version,
                    "display_unit": str(data.display_unit),
                    "measurements": data.measurements,
                }
            )
            + "\n"
        )


async def run_service(args: argparse.Namespace) -> int:
    load_dotenv(REPO_ROOT / ".env")
    configure_captures_dir()
    api_url = (args.api_url or os.environ.get("SCALE_API_URL") or "http://127.0.0.1:3000").strip()
    api_key = (args.api_key or os.environ.get("SCALE_API_KEY") or "").strip()
    min_lb = float(os.environ.get("SCALE_MIN_LB", DEFAULT_MIN_LB))
    max_lb = float(os.environ.get("SCALE_MAX_LB", DEFAULT_MAX_LB))

    if args.flush_only:
        if not api_key:
            log.error("SCALE_API_KEY is not set; cannot flush pending readings.")
            return 1
        sent = flush_pending(api_url, api_key)
        log.info("Flush complete: %d reading(s) sent.", sent)
        return 0

    if not args.dry_run and not api_key:
        log.error(
            "SCALE_API_KEY is not set in .env or environment. "
            "Create a secret phrase in Settings -> Secret phrases, add SCALE_API_KEY=<phrase> to .env, "
            "and restart BodyTracker-ScaleListener. Sleeping 60 s before exit."
        )
        await asyncio.sleep(60)
        return 1

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            # Windows ProactorEventLoop doesn't support add_signal_handler; KeyboardInterrupt handles SIGINT.
            pass

    if not args.dry_run:
        await asyncio.to_thread(flush_pending, api_url, api_key)

    device_info = None if args.rescan else resolve_configured_device()
    if device_info is None:
        device_info = await discover_scale(stop_event)
        if device_info is None:
            return 0

    address, model = device_info
    scale_cls = SCALE_CLASSES.get(model)
    if scale_cls is None:
        log.error("Unsupported scale model: %s", model)
        return 1

    last_sent: LastSent | None = None
    got_one = asyncio.Event()
    reading_queue: asyncio.Queue[ScaleData] = asyncio.Queue()
    hb_status = "ok"
    hb_error: str | None = None
    hb_error_at: float | None = None
    ERROR_AGE_OUT_SEC = 15 * 60.0

    def set_heartbeat(status: str, error: str | None = None) -> None:
        nonlocal hb_status, hb_error, hb_error_at
        hb_status = status
        hb_error = error
        hb_error_at = time.monotonic() if status != "ok" else None
        write_heartbeat(status, error)

    def on_reading(data: ScaleData) -> None:
        loop.call_soon_threadsafe(reading_queue.put_nowait, data)

    async def process_readings() -> None:
        nonlocal last_sent
        while not stop_event.is_set():
            # Age out transient errors/warnings after 15 min of healthy idle if queue is empty
            if (
                hb_status != "ok"
                and hb_error_at is not None
                and not PENDING_QUEUE.is_file()
                and (time.monotonic() - hb_error_at) >= ERROR_AGE_OUT_SEC
            ):
                set_heartbeat("ok")
            else:
                write_heartbeat(hb_status, hb_error)
            try:
                data = await asyncio.wait_for(reading_queue.get(), timeout=PENDING_FLUSH_INTERVAL_SEC)
            except asyncio.TimeoutError:
                if not args.dry_run and PENDING_QUEUE.is_file():
                    await asyncio.to_thread(flush_pending, api_url, api_key)
                    if not PENDING_QUEUE.is_file() and hb_status == "warning":
                        set_heartbeat("ok")
                continue

            try:
                append_raw_capture(data)
                payload = build_reading_payload(data, model)
                if payload is None:
                    log.warning("Ignored out-of-range or empty reading: %s", data.measurements)
                    continue

                weight_kg = float(payload["weightKg"])
                impedance_ohm = payload.get("impedanceOhm")
                lb = weight_kg * KG_TO_LB

                if lb < min_lb or lb > max_lb:
                    log.info(
                        "Ignored reading %.1f lb (outside %.0f-%.0f lb filter; likely someone else)",
                        lb,
                        min_lb,
                        max_lb,
                    )
                    continue

                now_mono = time.monotonic()

                if is_duplicate(last_sent, weight_kg, impedance_ohm, now_mono):
                    log.info("Skipped duplicate reading: %.1f lb (%.2f kg)", lb, weight_kg)
                    continue

                imp_str = f", impedance={impedance_ohm} ohm" if impedance_ohm is not None else ""
                if args.dry_run:
                    log.info("[DRY RUN] %.1f lb (%.2f kg%s) -> %s", lb, weight_kg, imp_str, json.dumps(payload))
                    last_sent = LastSent(weight_kg, impedance_ohm, now_mono)
                    got_one.set()
                    continue

                ok, permanent, detail = await asyncio.to_thread(post_reading, api_url, api_key, payload)
                if ok:
                    log.info("Posted reading %.1f lb (%.2f kg%s): %s", lb, weight_kg, imp_str, detail)
                    last_sent = LastSent(weight_kg, impedance_ohm, now_mono)
                    if PENDING_QUEUE.is_file():
                        await asyncio.to_thread(flush_pending, api_url, api_key)
                    if not PENDING_QUEUE.is_file():
                        set_heartbeat("ok")
                elif permanent:
                    log.error("Permanent 4xx posting reading %.1f lb (%s); moving to dead-letter", lb, detail)
                    append_dead_letter(payload, detail)
                    set_heartbeat("warning", detail)
                else:
                    log.error("Failed to post reading %.1f lb (%s); queuing for retry", lb, detail)
                    enqueue_pending(payload)
                    last_sent = LastSent(weight_kg, impedance_ohm, now_mono)
                    set_heartbeat("warning", detail)
                got_one.set()
            except Exception as exc:
                # Per-reading error isolation (Phase 14 WS7): one bad frame must never kill the worker.
                log.exception("Unexpected error processing scale reading: %s", exc)
                set_heartbeat("error", str(exc))

    worker = asyncio.create_task(process_readings())
    backoff = 2.0
    ble_errors = 0

    try:
        while not stop_event.is_set():
            scale = scale_cls(address, on_reading)
            try:
                log.info("Listening for %s weigh-ins (posting to %s)", model.value, api_url)
                await scale.async_start()
                backoff = 2.0
                ble_errors = 0
                if not PENDING_QUEUE.is_file():
                    set_heartbeat("ok")

                if args.once:
                    done, _ = await asyncio.wait(
                        [asyncio.create_task(got_one.wait()), asyncio.create_task(stop_event.wait())],
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    for task in done:
                        task.result()
                    break

                # Periodically recycle the BLE scanner so Windows WinRT never goes stale after sleep/wake.
                await wait_or_stop(stop_event, SCANNER_REFRESH_SEC)
                if not stop_event.is_set():
                    log.debug("Recycling BLE scanner for health check")
            except Exception as exc:
                ble_errors += 1
                log.warning("Scale listener error (#%d): %s; restarting in %.0f s", ble_errors, exc, backoff)
                set_heartbeat("error", str(exc))
                if ble_errors >= REDISCOVER_AFTER_ERRORS and not os.environ.get("SCALE_BLE_ADDRESS", "").strip():
                    log.warning("Cached scale address failed %d times; clearing cache and rediscovering...", ble_errors)
                    DEVICE_CACHE.unlink(missing_ok=True)
                    rediscovered = await discover_scale(stop_event)
                    if rediscovered is not None:
                        address, model = rediscovered
                        scale_cls = SCALE_CLASSES.get(model, scale_cls)
                        ble_errors = 0
                        backoff = 2.0
                        continue
                await wait_or_stop(stop_event, backoff)
                backoff = min(30.0, backoff * 2.0)
            finally:
                try:
                    await scale.async_stop()
                except Exception:
                    pass
    finally:
        stop_event.set()
        worker.cancel()
        try:
            await worker
        except asyncio.CancelledError:
            pass

    return 0


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--api-url", default=None, help="Body Tracker base URL (default: SCALE_API_URL or http://127.0.0.1:3000)")
    ap.add_argument("--api-key", default=None, help="Secret phrase (default: SCALE_API_KEY from .env)")
    ap.add_argument("--dry-run", action="store_true", help="Listen and print readings without posting to the API")
    ap.add_argument("--once", action="store_true", help="Exit after receiving one reading")
    ap.add_argument("--rescan", action="store_true", help="Ignore cached BLE device and scan fresh")
    ap.add_argument("--flush-only", action="store_true", help="Flush queued readings and exit")
    ap.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    args = ap.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    if not args.verbose:
        logging.getLogger("bleak").setLevel(logging.WARNING)
        logging.getLogger("etekcity_esf551_ble").setLevel(logging.WARNING)

    try:
        code = asyncio.run(run_service(args))
    except KeyboardInterrupt:
        log.info("Stopped by user.")
        code = 0
    sys.exit(code)


if __name__ == "__main__":
    main()
