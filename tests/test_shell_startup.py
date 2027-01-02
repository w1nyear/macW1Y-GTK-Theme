"""The overlay for the login never stands in the way of the packaged GNOME Shell."""
import importlib.machinery
import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / 'bin/mac-shell-startup'
STOCK = """import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
    async _prepareStartupAnimation() {
        this.addChrome(this._coverPane);
    }
    async _startupAnimationSession() {
            await Main.overview.runStartupAnimation();
    }
    _startupAnimationComplete() {
    }
"""


class ShellStartup(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        sys.dont_write_bytecode = True
        loader = importlib.machinery.SourceFileLoader('shell_startup', str(SCRIPT))
        with mock.patch.dict(os.environ, {'XDG_CACHE_HOME': tmp.name, 'XDG_RUNTIME_DIR': tmp.name}):
            self.module = importlib.util.module_from_spec(importlib.util.spec_from_loader('shell_startup', loader))
            loader.exec_module(self.module)
        library = self.root / 'libshell-51.so'
        library.write_bytes(b'x')
        for target, value in (('allowed', lambda: True), ('packaged_layout', lambda path: STOCK)):
            patcher = mock.patch.object(self.module, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = mock.patch.object(self.module.glob, 'glob', lambda p: [str(library)] if 'lib64' in p else [])
        patcher.start()
        self.addCleanup(patcher.stop)

    def environment(self):
        return Path(self.module.ENV_FILE).read_text()

    def test_gives_the_overlay(self):
        self.assertIsNone(self.module.main())
        self.assertIn('/org/gnome/shell/ui/layout.js=', self.environment())
        self.assertIn('_macStartupCover', Path(self.module.LAYOUT).read_text())

    def test_steps_back_once_after_a_failed_start(self):
        self.module.main()
        self.assertIsNotNone(self.module.main())
        self.assertEqual(self.environment(), '')
        self.assertIsNone(self.module.main())

    def test_unknown_layout_gives_nothing(self):
        with mock.patch.object(self.module, 'packaged_layout', lambda path: STOCK.replace('runStartupAnimation', 'other')):
            with self.assertRaises(ValueError):
                self.module.main()
        self.assertEqual(self.environment(), '')

    def test_switched_off(self):
        with mock.patch.object(self.module, 'allowed', lambda: False):
            self.assertIsNotNone(self.module.main())
        self.assertEqual(self.environment(), '')


if __name__ == '__main__':
    unittest.main()
