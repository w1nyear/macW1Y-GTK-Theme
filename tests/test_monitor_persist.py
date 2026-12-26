"""Smoke tests for Super+P monitor layout persistence (Rust binary bin/mac-monitor-persist)."""
import os
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


class MonitorPersistTests(unittest.TestCase):
    def test_rust_binary_and_source_present(self):
        bin_path = ROOT / "bin" / "mac-monitor-persist"
        src_path = ROOT / "rust" / "mac-monitor-persist" / "src" / "main.rs"
        self.assertTrue(bin_path.is_file(), "bin/mac-monitor-persist missing")
        self.assertTrue(os.access(bin_path, os.X_OK), "bin/mac-monitor-persist not executable")
        self.assertEqual(bin_path.read_bytes()[:4], b"\x7fELF", "expected compiled Rust ELF binary")
        self.assertTrue(src_path.is_file(), "rust/mac-monitor-persist/src/main.rs missing")
        src = src_path.read_text(encoding="utf-8")
        self.assertIn("monitor-profiles.json", src)
        self.assertIn("org.gnome.Mutter.DisplayConfig", src)


if __name__ == "__main__":
    unittest.main()
