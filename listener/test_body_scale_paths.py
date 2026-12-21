"""Unit tests for configurable CAPTURES_DIR in listener/body_scale_service.py."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path

import body_scale_service as svc


class TestCapturesDirConfiguration(unittest.TestCase):
    def setUp(self) -> None:
        self._orig_env = os.environ.get("CAPTURES_DIR")

    def tearDown(self) -> None:
        if self._orig_env is None:
            os.environ.pop("CAPTURES_DIR", None)
        else:
            os.environ["CAPTURES_DIR"] = self._orig_env
        svc.configure_captures_dir(svc.REPO_ROOT / "captures")

    def test_defaults_to_repo_captures_when_unset(self) -> None:
        os.environ.pop("CAPTURES_DIR", None)
        resolved = svc.configure_captures_dir()
        self.assertEqual(resolved, svc.REPO_ROOT / "captures")
        self.assertEqual(svc.HEARTBEAT_FILE, svc.REPO_ROOT / "captures" / "scale-heartbeat.json")
        self.assertEqual(svc.DEVICE_CACHE, svc.REPO_ROOT / "captures" / "scale-device.json")

    def test_honors_captures_dir_env_and_writes_heartbeat(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            nested = Path(tmp) / "BodyTracker" / "captures"
            os.environ["CAPTURES_DIR"] = str(nested)
            resolved = svc.configure_captures_dir()
            self.assertEqual(resolved, nested)
            self.assertEqual(svc.HEARTBEAT_FILE, nested / "scale-heartbeat.json")

            svc.write_heartbeat("ok")
            self.assertTrue(svc.HEARTBEAT_FILE.is_file())
            data = json.loads(svc.HEARTBEAT_FILE.read_text(encoding="utf-8"))
            self.assertEqual(data["status"], "ok")
            self.assertIn("updatedAt", data)


if __name__ == "__main__":
    unittest.main()
