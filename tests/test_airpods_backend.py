import sys
import unittest
from pathlib import Path

PATH = Path(__file__).resolve().parents[1] / "extensions/eval-helper@mactheme/airpods_backend.py"
if str(PATH.parent) not in sys.path:
    sys.path.insert(0, str(PATH.parent))
from types import ModuleType

backend = ModuleType("airpods_backend")
exec(compile(PATH.read_text(), str(PATH), "exec"), backend.__dict__)


class AirPodsBackendTests(unittest.TestCase):
    def test_noise_commands_and_reports(self):
        for mode in range(4):
            packet = backend.command(0x0D, mode + 1)
            self.assertEqual(len(packet), 11)
            self.assertEqual(backend.parse_state(packet), {"NoiseControlMode": mode})

    def test_conversation_and_invalid_packets(self):
        self.assertEqual(backend.parse_state(backend.command(0x28, 1)),
                         {"ConversationalAwareness": True})
        self.assertEqual(backend.parse_state(backend.command(0x28, 2)),
                         {"ConversationalAwareness": False})
        for packet in (b"", backend.CONTROL, backend.command(0x0D, 9),
                       backend.command(0x25, 1)):
            self.assertEqual(backend.parse_state(packet), {})

    def test_head_tracking_uses_devmotion6_only(self):
        source = PATH.read_text()
        self.assertIn("sensor(0x10, 10000)", source)
        self.assertNotIn("sensor(0x0e, 40000)", source)
        self.assertNotIn("sensor(0x0e, 0)", source)
