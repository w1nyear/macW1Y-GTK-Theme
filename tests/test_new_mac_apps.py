"""Unit tests for native C macOS-style macW1Y utilities."""

import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BIN_DIR = REPO_ROOT / "bin"


class TestNewMacApps(unittest.TestCase):
    def test_all_new_apps_are_native_elf_binaries(self) -> None:
        for name in (
            "mac-sound-play",
            "mac-sound-daemon",
            "mac-force-quit",
            "mac-activity-monitor",
            "mac-clock",
            "mac-notes",
            "mac-calculator",
            "mac-mail",
            "mac-archive-utility",
            "mac-preview",
            "mac-time-machine",
        ):
            p = BIN_DIR / name
            self.assertTrue(p.is_file(), f"Missing binary {p}")
            with open(p, "rb") as f:
                magic = f.read(4)
            self.assertEqual(magic, b"\x7fELF", f"{name} is not a native ELF binary")

    def test_help_flags_exit_zero(self) -> None:
        for name in (
            "mac-sound-play",
            "mac-archive-utility",
            "mac-preview",
            "mac-time-machine",
        ):
            res = subprocess.run([str(BIN_DIR / name), "--help"], capture_output=True, text=True, timeout=5)
            self.assertEqual(res.returncode, 0, f"{name} --help failed: {res.stderr}")

    def test_archive_utility_compress_and_extract_roundtrip(self) -> None:
        td = Path(tempfile.mkdtemp(prefix="macw1y_au_c_test_"))
        try:
            src = td / "sample.txt"
            src.write_text("hello native C macW1Y", encoding="utf-8")
            r1 = subprocess.run(
                [str(BIN_DIR / "mac-archive-utility"), "--compress", "--headless", str(src)],
                capture_output=True,
                text=True,
                timeout=10,
            )
            self.assertEqual(r1.returncode, 0, r1.stderr)
            zip_path = td / "sample.zip"
            self.assertTrue(zip_path.is_file(), "sample.zip was not created")
            src.unlink()

            r2 = subprocess.run(
                [str(BIN_DIR / "mac-archive-utility"), "--headless", str(zip_path)],
                capture_output=True,
                text=True,
                timeout=10,
            )
            self.assertEqual(r2.returncode, 0, r2.stderr)
            self.assertTrue(src.is_file(), "sample.txt was not extracted")
            self.assertEqual(src.read_text(encoding="utf-8"), "hello native C macW1Y")
        finally:
            shutil.rmtree(td, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
