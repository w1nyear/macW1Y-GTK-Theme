import math
import unittest
from pathlib import Path

PATH = Path(__file__).resolve().parents[1] / "extensions/eval-helper@mactheme/airpods_backend.py"
from types import ModuleType

backend = ModuleType("airpods_backend")
exec(compile(PATH.read_text(), str(PATH), "exec"), backend.__dict__)


class AirPodsBackendTests(unittest.TestCase):
    def test_sofa_angle_bracket_wraps_and_interpolates(self):
        self.assertEqual(backend.spatial._angle_bracket(31.0, 2.0),
                         (30.0, 32.0, 0.5))
        lower, upper, weight = backend.spatial._angle_bracket(359.0, 2.0)
        self.assertEqual((lower, upper), (358.0, 0.0))
        self.assertTrue(math.isclose(weight, 0.5))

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
