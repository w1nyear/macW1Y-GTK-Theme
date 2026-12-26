"""App folder sync, Eco mode, GPU and Steam helpers, theme files, shell overlay version."""
import contextlib
import io
import json
import os
import pathlib
import subprocess
import sys
import types
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from test_safety_regressions import ROOT, load_script
from test_uninstall_regressions import Base, load_sync

APPS = ".local/share/applications/"


class SyncTests(Base):
    def test_programs_sharing_a_first_word_are_all_kept(self):
        m = load_sync(self.tmp)
        keys = [m.launch_key(c) for c in (
            "/usr/bin/flatpak run --command=a org.a.App @@u %U @@", "/usr/bin/flatpak run --command=b org.b.App",
            "env BAMF_DESKTOP_FILE_HINT=/x/a.desktop /snap/bin/a %u", "env BAMF_DESKTOP_FILE_HINT=/x/b.desktop /snap/bin/b %u",
            "libreoffice --writer %U", "libreoffice --calc %U")]
        self.assertEqual(len(set(keys)), 6)
        self.assertEqual(m.launch_key("firefox %u"), m.launch_key("firefox %U"))
        self.assertEqual(m.launch_key("env __NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia game"), ("game",))

    def test_copies_do_not_outlive_the_package_and_own_launchers_win(self):
        m = load_sync(self.tmp)
        system = self.put("usr/game.desktop", "Exec=game\n")
        copy = self.put(APPS + "game.desktop", f"Exec=game\nX-Mac-Real-Path={system}\n")
        orphan = self.put(APPS + "gone.desktop", "Exec=gone\nX-Mac-Real-Path=/usr/share/applications/gone.desktop\n")
        own = self.put(APPS + "steam.desktop", "Exec=steam -mine\n")
        image = self.put(APPS + "img.desktop", "X-Mac-Real-Path=/home/me/appimages/a.AppImage\n")
        m.drop_orphan_copies()
        self.assertFalse(orphan.exists())
        self.assertTrue(copy.exists() and own.exists() and image.exists())
        self.assertEqual(m.own_launcher("game.desktop"), "")
        self.assertEqual(m.own_launcher("steam.desktop"), str(own))
        self.assertEqual(m.own_launcher("img.desktop"), str(image))
        self.assertEqual(m.own_launcher("none.desktop"), "")

    def test_gpu_hint_goes_to_the_main_section(self):
        m = load_sync(self.tmp)
        f = self.put("a.desktop")
        m.write_gpu_preference(str(f), ["[Desktop Entry]\n", "Exec=a\n", "\n", "[Desktop Action x]\n", "Exec=b\n"])
        text = f.read_text()
        self.assertLess(text.index("PrefersNonDefaultGPU"), text.index("[Desktop Action"))
        self.assertIn("Exec=b", text)

    def test_whole_sync_with_flatpaks_and_an_own_steam_launcher(self):
        m = load_sync(self.tmp)

        class Info:
            def __init__(self, path):
                self.d = dict(l.split("=", 1) for l in pathlib.Path(path).read_text().split("\n[")[0].splitlines() if "=" in l)

            should_show = lambda self: self.d.get("NoDisplay") != "true"
            get_name = lambda self: self.d["Name"]
            get_commandline = lambda self: self.d["Exec"]
            get_categories = lambda self: self.d.get("Categories")
            get_icon = lambda self: None
        m.Gio = types.SimpleNamespace(DesktopAppInfo=types.SimpleNamespace(new_from_filename=Info))
        m.resolve_icon = lambda *a: None
        m.icon_exists_in_theme = lambda n: True
        system = self.tmp / "system"
        for n, cmd in (("org.a", "flatpak run org.a"), ("org.b", "flatpak run org.b"), ("steam", "steam"), ("hidden", "hidden")):
            self.put(f"system/{n}.desktop", f"[Desktop Entry]\nName={n}\nExec={cmd}\nIcon=x\n" + ("Categories=Game;\n" if n == "org.b" else ""))
        own = self.put(APPS + "steam.desktop", "[Desktop Entry]\nName=steam\nExec=steam -mine\nIcon=x\n\n[Desktop Action a]\nExec=steam -a\n")
        self.put(APPS + "hidden.desktop", "[Desktop Entry]\nName=hidden\nExec=hidden\nNoDisplay=true\n")
        real_isdir, real_walk, real_link = os.path.isdir, os.walk, os.symlink
        fix = lambda p: str(system) if p == "/usr/share/applications" else p
        try:
            os.symlink = lambda *a, **k: None
            os.walk = lambda p, *a, **k: real_walk(fix(p), *a, **k)
            os.path.isdir = lambda p: real_isdir(fix(p))
            for _ in range(2):
                m._sync_internal()
        finally:
            os.walk, os.path.isdir, os.symlink = real_walk, real_isdir, real_link
        shown = {p.name: p.read_text() for p in pathlib.Path(m.APPS_DIR).glob("*.desktop")}
        self.assertEqual(sorted(shown), ["org.a.desktop", "org.b.desktop", "steam.desktop"])
        self.assertIn("Exec=steam -mine", shown["steam.desktop"])
        self.assertEqual(own.read_text().count("PrefersNonDefaultGPU"), 1)
        self.assertIn("Exec=steam -mine", own.read_text())
        self.assertIn("X-Mac-Real-Path=" + str(system), (self.tmp / APPS / "org.b.desktop").read_text())

    def trash(self, m, name, content):
        m.time = types.SimpleNamespace(sleep=lambda s: None, time=lambda: 0)
        t = pathlib.Path(m.TRASH_DIR) / name
        t.parent.mkdir(parents=True, exist_ok=True)
        t.write_text(content)
        info = pathlib.Path(m.TRASH_INFO_DIR) / (name + ".trashinfo")
        info.parent.mkdir(parents=True, exist_ok=True)
        info.write_text(f"[Trash Info]\nPath={m.APPS_DIR}/{name}\n")
        m.handle_trash(str(info))

    def test_removing_an_appimage_spares_a_similar_name(self):
        m = load_sync(self.tmp)
        images = pathlib.Path(m.APPIMAGES_DIR)
        images.mkdir(parents=True, exist_ok=True)
        other, mine = images / "FooBar.AppImage", images / "My Foo.AppImage"
        other.write_text("x")
        mine.write_text("x")
        self.trash(m, "Foo.desktop", f'Name=Foo\nExec="{mine}" %U\nX-Mac-AppImage=true\nX-Mac-Real-Path={self.tmp}/{APPS}appimage-foo.desktop\n')
        self.assertTrue(other.exists())
        self.assertFalse(mine.exists())
        self.assertEqual(len(m.trashed), 1)

    def test_removing_an_app_spares_the_launcher_of_a_longer_name(self):
        m = load_sync(self.tmp)
        d = pathlib.Path(m.INSTALLED_APPS_DIR)
        for n in ("foo", "foobar"):
            (d / n).mkdir(parents=True)
            self.put(f"{APPS}local-{n}.desktop", f'Exec="{d}/{n}/run" %U\nX-Mac-Installed-App=true\nX-Mac-App-Dir={d}/{n}\n')
        self.trash(m, "Foo.desktop", f'Name=Foo\nExec="{d}/foo/run" %U\nX-Mac-Installed-App=true\nX-Mac-App-Dir={d}/foo\n')
        self.assertFalse((self.tmp / APPS / "local-foo.desktop").exists())
        self.assertTrue((self.tmp / APPS / "local-foobar.desktop").exists())
        self.assertTrue((d / "foobar").exists())
        self.assertEqual(len(m.trashed), 1, "the program folder goes to the trash")


class EcoMode(Base):
    def load(self, states):
        m = load_script("bin/mac-lowspec-optimizer", self.tmp)
        m.SYSTEM_STATE_FILE = str(self.tmp / "etc/state.json")
        self.calls = []

        def run(cmd, **k):
            self.calls.append(cmd)
            return types.SimpleNamespace(returncode=0, stdout=states.get(cmd[-1], "not-found") if "is-enabled" in cmd else "", stderr="")
        m.subprocess = types.SimpleNamespace(run=run, DEVNULL=None)
        m.require_sudo = lambda: None
        return m

    def test_only_services_it_turned_off_come_back(self):
        m = self.load({"apport.service": "enabled", "whoopsie.service": "disabled", "localsearch-3.service": "static",
                       "tracker-miner-fs-3.service": "masked"})
        changed = m.optimize_background_services(True)
        self.assertEqual(changed, ["apport.service", "localsearch-3.service"])
        self.calls.clear()
        m.optimize_background_services(False, changed)
        self.assertEqual([c[-1] for c in self.calls], changed)

    def test_newest_state_wins(self):
        m = self.load({})
        old = self.put("etc/state.json", '{"enabled": true}')
        os.utime(old, (1, 1))
        self.put(".config/macW1Y/lowspec-engine.json", '{"enabled": false}')
        self.assertFalse(m.load_state()["enabled"])

    def test_installer_sysctl_file_survives_restore(self):
        m = self.load({})
        m.SHARED_SYSCTL_CONF = str(self.put("etc/99-macw1y-performance.conf", "# macW1Y Gaming\nvm.max_map_count = 1\n"))
        m.restore_sysctl_optimizations()
        self.assertFalse([c for c in self.calls if m.SHARED_SYSCTL_CONF in c])
        self.assertIn(["sudo", "sysctl", "--system"], self.calls)
        self.assertGreater(os.path.basename(m.SYSCTL_CONF), "99-macw1y-performance.conf")

    def test_desktop_commands_reach_the_user_session(self):
        m = self.load({})
        m.SESSION_USER = types.SimpleNamespace(pw_uid=1000, pw_name="me")
        m.run_user("gsettings", "set", "a", "b", "c")
        cmd = self.calls[0]
        self.assertEqual(cmd[:3], ["runuser", "-u", "me"])
        self.assertIn("DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus", cmd)
        self.assertEqual(cmd[-5:], ["gsettings", "set", "a", "b", "c"])


class Tools(Base):
    def test_battery_never_picks_a_heavier_profile(self):
        m = load_script("bin/mac-graphics-profile", self.tmp)
        for req, cap, expected in (("eco", 80, "eco"), ("performance", 80, "performance"), ("high", 80, "balanced"),
                                   ("balanced", 10, "performance"), ("eco", 10, "eco"), ("auto", 80, "balanced")):
            m.load_config = lambda: {"profile": req, "auto_power_adapt": True}
            m.get_battery_info = lambda: {"present": True, "status": "Discharging", "capacity": cap}
            self.assertEqual(m.resolve_effective_profile()[0], expected, (req, cap))

    def test_xresources_keeps_other_settings(self):
        m = load_script("bin/mac-apply-theme", self.tmp)
        f = self.put(".Xresources", "Xft.dpi: 144\nXcursor.size: 48\n! note\n")
        for _ in range(2):
            m.update_xresources(str(f), {"Xcursor.theme": "macW1Y", "Xcursor.size": "24"})
        self.assertEqual(f.read_text(), "Xft.dpi: 144\n! note\nXcursor.theme: macW1Y\nXcursor.size: 24\n")

    def test_gpu_mode_works_without_prime_select_and_rejects_typos(self):
        m = load_script("bin/mac-gpu-manager", self.tmp)
        calls = []
        m.shutil = types.SimpleNamespace(which=lambda n: None)
        m.subprocess = types.SimpleNamespace(run=lambda c, **k: calls.append(c), DEVNULL=None)
        m.enable_nvidia_sleep = m.sync_applications_of_caller = lambda: None
        m.apply_user_systemd_env = lambda enable: None
        real_open, real_makedirs, real_chmod = open, os.makedirs, os.chmod
        m.open = lambda p, *a, **k: real_open(self.tmp / os.path.basename(p), *a, **k)
        m.os = types.SimpleNamespace(makedirs=lambda *a, **k: None, chmod=lambda *a: None, remove=lambda p: None,
                                     path=types.SimpleNamespace(exists=lambda p: False, expanduser=os.path.expanduser))
        m.set_mode("hybrid")
        self.assertFalse([c for c in calls if c[0] == "prime-select"])
        res = subprocess.run([sys.executable, str(ROOT / "bin/mac-gpu-manager"), "set", "nvidai"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 1)
        self.assertIn("Unknown mode", res.stderr)

    def test_steam_start_keeps_the_shader_cache(self):
        steam = self.tmp / ".local/share/Steam"
        cache = steam / "steamapps/shadercache/730/mesa_shader_cache_sf"
        cache.mkdir(parents=True)
        env = {"HOME": str(self.tmp), "PATH": "/usr/bin:/bin"}
        tool = str(ROOT / "bin/mac-steam-shader-optimizer")
        subprocess.run(["bash", tool], env=env, check=True, capture_output=True)
        self.assertTrue(cache.exists())
        res = subprocess.run(["bash", tool, "status"], env=env, capture_output=True, text=True)
        self.assertNotIn("local:", res.stderr)
        subprocess.run(["bash", tool, "clean"], env=env, check=True, capture_output=True)
        self.assertFalse(cache.exists())

    def test_light_theme_is_healthy(self):
        m = load_script("bin/mac-diagnostics", self.tmp)
        manifest = json.loads(pathlib.Path(m.MANIFEST_PATH).read_text(encoding="utf-8"))["theme"]
        values = {"color-scheme": "prefer-light", "gtk-theme": "macW1Y-Light", "icon-theme": "macW1Y", "name": "macW1Y-Light",
                  "cursor-theme": manifest["cursor_theme"], "font-name": manifest["font_name"], "theme-name": manifest["sound_theme"]}
        m.get_gsettings = lambda schema, key: values[key]
        m.LOCK_PATH = str(self.tmp / "none")
        m.subprocess = types.SimpleNamespace(check_output=lambda *a, **k: "1\n")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            m.run_diagnostics()
        self.assertNotIn("Expected", out.getvalue().split("2.")[0])

    def test_capcut_library_stays_without_a_replacement(self):
        app = ".wine/drive_c/users/me/AppData/Local/CapCut/Apps/1.0/"
        self.put(app + "CapCut.exe")
        dll = self.put(app + "metasecml.dll", "original")
        tool = self.put("tool/mac-capcut-fix", (ROOT / "bin/mac-capcut-fix").read_text(encoding="utf-8"))
        subprocess.run(["bash", str(tool)], env={"HOME": str(self.tmp), "PATH": "/usr/bin:/bin"}, check=True, capture_output=True)
        self.assertEqual(dll.read_text(), "original")

    def test_fast_startup_does_not_end_its_own_session(self):
        self.assertNotIn("terminate-user", (ROOT / "bin/mac-fast-startup").read_text(encoding="utf-8"))

    def test_overlay_of_another_gnome_version_is_bypassed(self):
        ui = self.tmp / "macW1Y/gnome-shell-overlay/ui"
        self.put("macW1Y/gnome-shell-overlay/ui/layout.js", "//")
        shell = self.put("real", '#!/bin/sh\n[ "$1" = --version ] && echo "GNOME Shell 48.1" || echo "overlay=$G_RESOURCE_OVERLAYS"\n', 0o755)
        env = {"HOME": str(self.tmp), "PATH": "/usr/bin:/bin", "REAL_SHELL": str(shell), "XDG_RUNTIME_DIR": str(self.tmp / "run")}
        for built, used in (("46", False), ("48", True), (None, True)):
            if built:
                (ui / "built-for").write_text(built + "\n")
            else:
                (ui / "built-for").unlink()
            out = subprocess.run(["sh", str(ROOT / "bin/gnome-shell"), "--mode=gdm"], env=env, capture_output=True, text=True).stdout
            self.assertEqual("layout.js=" in out, used, (built, out))


if __name__ == "__main__":
    unittest.main()
