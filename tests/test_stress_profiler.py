import importlib.machinery
import importlib.util
import os
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def load_stress_module():
    path = str(REPO_ROOT / "bin" / "mac-stress-test")
    loader = importlib.machinery.SourceFileLoader("mac_stress_test", path)
    spec = importlib.util.spec_from_loader("mac_stress_test", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


class TestStressProfilerHarness(unittest.TestCase):
    def test_stress_script_and_js_module_exist(self):
        script = REPO_ROOT / "bin" / "mac-stress-test"
        js_mod = REPO_ROOT / "extensions" / "kiwi@kemma" / "apps" / "stressProfiler.js"
        self.assertTrue(script.is_file())
        self.assertTrue(os.access(script, os.X_OK))
        self.assertTrue(js_mod.is_file())
        js_text = js_mod.read_text(encoding="utf-8")
        for method in (
            "Ping",
            "StartSampling",
            "ResetMark",
            "GetSnapshot",
            "StopSampling",
            "GetWindowState",
            "CloseWindowsExcept",
            "RunScenario",
        ):
            self.assertIn(f'<method name="{method}">', js_text)

    def test_safety_filters_block_games_and_destructive_commands(self):
        mod = load_stress_module()
        for dangerous in (
            "pkexec /usr/bin/something",
            "systemctl reboot",
            "gnome-session-quit --logout",
            "/usr/local/bin/mac-uninstall-app foo",
        ):
            self.assertIsNotNone(mod.BAD_EXEC.search(dangerous), dangerous)

        for excluded_id in (
            "com.valvesoftware.Steam.desktop",
            "net.lutris.Lutris.desktop",
            "antigravity.desktop",
            "euro-truck-simulator-2.desktop",
        ):
            self.assertIsNotNone(mod.BAD_ID.search(excluded_id), excluded_id)


if __name__ == "__main__":
    unittest.main()
