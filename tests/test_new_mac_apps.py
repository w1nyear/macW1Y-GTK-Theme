"""Unit tests for new macOS-style macW1Y utilities."""

import shutil
import tempfile
import threading
import unittest
from importlib.machinery import SourceFileLoader
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def _load_bin(name: str):
    return SourceFileLoader(f"mac_bin_{name.replace('-', '_')}", str(REPO_ROOT / "bin" / name)).load_module()


class TestNewMacApps(unittest.TestCase):
    def test_sound_play_resolves_theme_sounds(self) -> None:
        mod = _load_bin("mac-sound-play")
        # Even if not yet installed to /usr/share/sounds, ~/.local/share/sounds/macW1Y exists on host or falls back cleanly
        res = mod.resolve_sound_file("trash-empty", "macW1Y")
        if res is not None:
            self.assertTrue(res.endswith("trash-empty.ogg") or res.endswith("trash-empty.oga"))

    def test_archive_utility_compress_and_extract(self) -> None:
        mod = _load_bin("mac-archive-utility")
        self.assertEqual(mod.strip_archive_suffix(Path("demo.tar.gz")), "demo")
        self.assertEqual(mod.strip_archive_suffix(Path("backup.zip")), "backup")

        td = Path(tempfile.mkdtemp(prefix="macw1y_au_test_"))
        try:
            src = td / "sample.txt"
            src.write_text("hello macW1Y", encoding="utf-8")
            zip_path = mod.compress_paths([src], lambda *_: None, threading.Event())
            self.assertTrue(zip_path.is_file())
            src.unlink()
            out = mod.extract_archive(zip_path, lambda *_: None, threading.Event())
            extracted = (out / "sample.txt") if out.is_dir() else out
            self.assertEqual(extracted.read_text(encoding="utf-8"), "hello macW1Y")
        finally:
            shutil.rmtree(td, ignore_errors=True)

    def test_force_quit_translations_and_listing(self) -> None:
        mod = _load_bin("mac-force-quit")
        apps = mod.list_running_apps()
        self.assertIsInstance(apps, list)
        title = mod.tr("force_quit_title", "Force Quit Applications")
        self.assertTrue(len(title) > 0)

    def test_time_machine_config_roundtrip(self) -> None:
        mod = _load_bin("mac-time-machine")
        td = Path(tempfile.mkdtemp(prefix="macw1y_tm_test_"))
        try:
            orig_cfg = mod.CONFIG_PATH
            mod.CONFIG_PATH = td / "timemachine.json"
            cfg = mod.load_config()
            cfg["auto_backup"] = True
            cfg["disk_path"] = str(td)
            mod.save_config(cfg)
            loaded = mod.load_config()
            self.assertTrue(loaded["auto_backup"])
            self.assertEqual(loaded["disk_path"], str(td))
            mod.CONFIG_PATH = orig_cfg
        finally:
            shutil.rmtree(td, ignore_errors=True)

    def test_finder_columns_human_size(self) -> None:
        mod = _load_bin("mac-finder-columns")
        self.assertEqual(mod.human_size(512), "512 B")
        self.assertEqual(mod.human_size(2048), "2.0 KB")


if __name__ == "__main__":
    unittest.main()
