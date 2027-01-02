"""The dock keeps what the user unpinned."""
import ast
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'bin/mac-sanitize-favorites.sh'
FINDER, LAUNCHPAD, SETTINGS = 'org.gnome.Nautilus.desktop', 'launchpad.desktop', 'org.gnome.Settings.desktop'


class DockFavorites(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.store = root / 'favs'
        fake = root / 'bin'
        fake.mkdir()
        (fake / 'gsettings').write_text(
            f'#!/bin/sh\n[ "$1" = get ] && cat "{self.store}"\n[ "$1" = set ] && printf "%s" "$4" > "{self.store}"\nexit 0\n')
        (fake / 'ptyxis').write_text('#!/bin/sh\n')
        for f in fake.iterdir():
            f.chmod(0o755)
        self.env = {'HOME': str(root), 'PATH': f'{fake}:{os.environ["PATH"]}'}

    def run_script(self, favs, *args):
        self.store.write_text(str(favs))
        subprocess.run([sys.executable, str(SCRIPT), *args], env=self.env, check=True, capture_output=True)
        return ast.literal_eval(self.store.read_text())

    def test_first_run_fills_the_dock(self):
        favs = self.run_script([])
        self.assertEqual(favs[:2], [FINDER, LAUNCHPAD])
        self.assertIn('org.gnome.Ptyxis.desktop', favs)
        self.assertEqual(favs[-1], SETTINGS)

    def test_login_never_pins_anything_back(self):
        mine = [FINDER, LAUNCHPAD]
        self.assertEqual(self.run_script(mine, '--login'), mine)
        self.assertEqual(self.run_script(mine), mine)

    def test_login_keeps_the_order(self):
        mine = [FINDER, SETTINGS, LAUNCHPAD]
        self.assertEqual(self.run_script(mine, '--login'), mine)

    def test_login_drops_removed_programs(self):
        self.assertEqual(self.run_script([FINDER, LAUNCHPAD, 'no.such.App.desktop'], '--login'), [FINDER, LAUNCHPAD])

    def test_update_restores_the_users_dock(self):
        self.run_script([FINDER, LAUNCHPAD], '--login')
        defaults = [FINDER, LAUNCHPAD, 'org.gnome.Ptyxis.desktop', SETTINGS]
        self.assertEqual(self.run_script(defaults, str([FINDER, LAUNCHPAD])), [FINDER, LAUNCHPAD])


if __name__ == '__main__':
    unittest.main()
