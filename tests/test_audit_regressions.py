"""Behavioural checks for the problems reported in issues #12-#25."""
import ast
import importlib.machinery
import importlib.util
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import types
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
INSTALL = (ROOT / "install.sh").read_text(encoding="utf-8")


def bash_function(name, text=INSTALL):
    return re.search(rf"^{name}\(\) \{{\n.*?^\}}", text, re.M | re.S).group(0)


def run_bash(script, **env):
    return subprocess.run(["bash", "-c", script], capture_output=True, text=True, env={**os.environ, **env})


def load_script(rel, home):
    os.environ["HOME"] = str(home)
    loader = importlib.machinery.SourceFileLoader("m_" + pathlib.Path(rel).name.replace("-", "_"), str(ROOT / rel))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    sys.dont_write_bytecode = True
    loader.exec_module(module)
    return module


class AuditRegressions(unittest.TestCase):
    def setUp(self):
        self._home = os.environ.get("HOME")
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)

    def tearDown(self):
        os.environ["HOME"] = self._home or "/"
        self._tmp.cleanup()

    def test_12_state_is_recorded_without_exec_bit(self):
        helper = self.tmp / "libexec"
        helper.mkdir()
        (helper / "macw1y-state.py").write_bytes((ROOT / "libexec/macw1y-state.py").read_bytes())
        (helper / "macw1y-state.py").chmod(0o644)
        run_bash(f'SCRIPT_DIR={self.tmp}; STATE_DIR={self.tmp}/state\n{bash_function("macw1y_state")}\n'
                 "macw1y_state record-service x.service --state static")
        data = json.loads((self.tmp / "state/install-manifest.json").read_text())
        self.assertIn("user:x.service", data["services"])
        self.assertNotRegex(INSTALL, r'exec "\$SCRIPT_DIR/libexec')

    def test_13_component_selection_survives_and_is_strict(self):
        block = INSTALL[INSTALL.index('COMPONENTS_FILE='):INSTALL.index('load_component_selection\n\nDRY_RUN')]
        conf = self.tmp / ".config/macw1y/components.conf"
        script = f'TARGET_HOME={self.tmp}; TARGET_USER=root\n{block}\n'
        run_bash(script + 'for v in "${COMPONENT_VARS[@]}"; do printf -v "$v" true; done; OPT_GRUB=false; save_component_selection')
        conf.write_text(conf.read_text() + "PATH=true\nOPT_GTK=$(touch /tmp/pwned)\n")
        res = run_bash(script + 'OPT_GRUB=true; P="$PATH"; load_component_selection; echo "$OPT_GRUB $OPT_GTK"; [ "$P" = "$PATH" ] && echo safe')
        self.assertEqual(res.stdout.split(), ["false", "true", "safe"])

    def test_13_grub_edit_keeps_user_parameters(self):
        root = self.tmp
        for d in ("etc/default", "etc/grub.d", "boot/grub/themes", "etc/systemd/system", "usr/share/mactheme"):
            (root / d).mkdir(parents=True)
        grub = root / "etc/default/grub"
        grub.write_text('GRUB_TIMEOUT=0\nGRUB_CMDLINE_LINUX_DEFAULT="quiet resume=UUID=abc cryptdevice=x"\nGRUB_CMDLINE_LINUX="nvidia.x=1"\n')
        for n in ("10_linux", "40_custom"):
            (root / "etc/grub.d" / n).write_text("#!/bin/sh\n# original\n")
            (root / "etc/grub.d" / n).chmod(0o755)
        body = bash_function("install_grub")
        body = re.sub(r'(?<![\w}/])/(etc|boot|usr/share/mactheme)(?=/)', rf"{root}/\1", body)
        res = run_bash(
            "set -e\nsudo(){ case \"$1\" in chown|systemctl|update-grub|python3|grub*) return 0;; esac; \"$@\"; }\n"
            "log_step(){ :; }; log_info(){ :; }; log_success(){ :; }; require_root(){ :; }; emit_progress(){ :; }\n"
            f"macw1y_has_grub(){{ return 0; }}; SCRIPT_DIR={ROOT}; DISTRO_ID=ubuntu\n{body}\ninstall_grub\ninstall_grub")
        self.assertEqual(res.returncode, 0, res.stderr)
        text = grub.read_text()
        self.assertIn("resume=UUID=abc cryptdevice=x", text)
        self.assertIn('GRUB_CMDLINE_LINUX="nvidia.x=1"', text)
        self.assertEqual(text.count("GRUB_THEME="), 1)
        self.assertIn("GRUB_TIMEOUT=0", (root / "etc/default/grub.bak_mactheme").read_text())
        for n in ("10_linux", "40_custom"):
            bak = root / "etc/grub.d" / f"{n}.bak_mactheme"
            self.assertIn("# original", bak.read_text())
            self.assertFalse(bak.stat().st_mode & 0o111, "grub-mkconfig would run the backup")

    def test_13_update_respects_flags(self):
        body = bash_function("run_incremental_update")
        for var in ("OPT_GRUB", "OPT_PLYMOUTH", "OPT_SHELL_OVERLAY", "OPT_FONTS", "OPT_ICONS", "OPT_SOUNDS", "OPT_WALLPAPERS"):
            self.assertIn(f'"${var}" = "true"', body)
        self.assertNotIn("grub.default", INSTALL)

    def test_14_nothing_is_changed_before_the_gui(self):
        head = INSTALL[:INSTALL.index("emit_progress() {")]
        self.assertNotIn("gsettings set", head)
        self.assertNotIn("gnome-extensions", head)

    def test_15_only_own_files_are_touched(self):
        self.assertNotIn("/usr/local/bin/* ", INSTALL.replace("/usr/local/bin/*;", ""))
        self.assertNotIn("/etc/sudoers.d/* ", INSTALL)
        self.assertNotIn('--user mask "$evo_svc"', INSTALL)

    def test_16_grub_binaries_are_not_patched(self):
        self.assertNotIn("patch_grub_keys.py", INSTALL)

    def test_15_login_methods_change_only_on_request(self):
        self.assertIn('GDM_DISABLE_AUTOLOGIN="false"', INSTALL)
        self.assertIn('if [ "$GDM_DISABLE_FINGERPRINT" = "true" ]', INSTALL)
        self.assertIn('if [ "$GDM_DISABLE_AUTOLOGIN" = "true" ] && [ -f "$gdm_config" ]', INSTALL)

    def test_17_no_dangling_symlinks(self):
        out = subprocess.run(["find", ".", "-path", "./.git", "-prune", "-o", "-xtype", "l", "-print"],
                             cwd=ROOT, capture_output=True, text=True).stdout
        self.assertEqual(out, "")

    def test_18_disk_utility_makes_no_false_claims(self):
        src = (ROOT / "src/mac_diskutility.c").read_text(encoding="utf-8")
        self.assertNotIn("Справний", src)
        self.assertNotIn("завершено без помилок", src)

    def test_19_only_the_selected_wine_app_is_removed(self):
        class Fake:
            def __getattr__(self, _):
                return Fake()

            def __call__(self, *a, **k):
                return Fake()
        trashed = []

        class File(Fake):
            def __init__(self, path=""):
                self.path = path

            def new_for_path(self, path):
                return File(path)

            def trash(self, _):
                trashed.append(self.path)
        gio = Fake()
        gio.File = File()
        repo = types.ModuleType("gi.repository")
        for n in ("GLib", "Gtk", "Gdk", "GdkPixbuf"):
            setattr(repo, n, Fake())
        repo.Gio = gio
        gi = types.ModuleType("gi")
        gi.require_version = lambda *a: None
        gi.repository = repo
        saved = {k: sys.modules.get(k) for k in ("gi", "gi.repository")}
        sys.modules.update({"gi": gi, "gi.repository": repo})
        try:
            m = load_script("bin/mac-sync-applications", self.tmp)
        finally:
            for k, v in saved.items():
                sys.modules.pop(k) if v is None else sys.modules.__setitem__(k, v)
        m.sync = lambda: None
        m.subprocess = types.SimpleNamespace(run=lambda *a, **k: None, Popen=None, DEVNULL=None)
        wa = pathlib.Path(m.WINE_APPS_DIR)
        for n in ("paint", "paintnet", "mypaint-saves"):
            (wa / n).mkdir()
        exe = wa / "paint/paint.exe"
        exe.touch()
        (pathlib.Path(m.TRASH_DIR) / "Paint.desktop").write_text(
            f'[Desktop Entry]\nName=Paint\nExec=/usr/local/bin/mac-wine-runner "{exe}"\nX-Mac-Wine-App=true\nX-Mac-Real-Path={exe}\n')
        info = pathlib.Path(m.TRASH_INFO_DIR) / "Paint.desktop.trashinfo"
        info.write_text(f"[Trash Info]\nPath={m.APPS_DIR}/Paint.desktop\n")
        m.handle_trash(str(info))
        self.assertEqual(trashed, [str(wa / "paint")])
        self.assertTrue((wa / "paintnet").is_dir() and (wa / "mypaint-saves").is_dir())
        self.assertEqual(m.wine_app_folder(str(wa) + "/../x"), "")

    def test_20_updater_is_deployed(self):
        cli = bash_function("install_mac_cli_and_overlays")
        self.assertIn("mac-update-checker", cli)
        self.assertIn("mac-update-boot.service", cli)

    def test_20_missing_unit_does_not_block_the_others(self):
        body = bash_function("install_user_systemd_units")
        src = self.tmp / "src"
        (src / "systemd/user").mkdir(parents=True)
        for u in ("mac-theme-sync.service", "mac-app-manager.service"):
            (src / "systemd" / u).touch()
        (src / "systemd/user/macw1y-update-check.timer").touch()
        res = run_bash('run_as_user(){ echo "$@"; }; log_warning(){ :; }; sync_or_update_file(){ cp "$1" "$2"; }; macw1y_state(){ :; }\n'
                       f'TARGET_HOME={self.tmp}/h; TARGET_USER=root; SCRIPT_DIR={src}\n{body}\ninstall_user_systemd_units')
        enabled = re.findall(r"enable --now (\S+)$", res.stdout, re.M)
        self.assertEqual(enabled, ["mac-theme-sync.service", "mac-app-manager.service", "macw1y-update-check.timer"])

    def test_21_user_bookmarks_are_kept(self):
        home = self.tmp / "h"
        marks = home / ".config/gtk-3.0/bookmarks"
        marks.parent.mkdir(parents=True)
        cmd = ["bash", str(ROOT / "bin/mac-generate-bookmarks.sh"), "root", str(home)]
        env = {**os.environ, "HOME": str(home), "LANG": "C.UTF-8"}
        subprocess.run(cmd, env=env, check=True)
        self.assertEqual(len(marks.read_text().splitlines()), 6)
        self.assertFalse((home / "Десктоп").exists() or (home / "Десктоп").is_symlink())
        marks.write_text("sftp://nas/share NAS\n")
        subprocess.run(cmd, env=env, check=True)
        self.assertEqual(marks.read_text(), "sftp://nas/share NAS\n")
        self.assertFalse((ROOT / "gtk-3.0/bookmarks").exists())

    def test_22_wrappers_do_not_force_a_vendor(self):
        for f in ("wine", "wine64", "mac-wine-runner", "mac-gpu-env-selector"):
            self.assertNotIn("MESA_LOADER_DRIVER_OVERRIDE", (ROOT / "bin" / f).read_text())
        if not os.path.exists("/proc/driver/nvidia/version"):
            for f in ("prime-run", "gamemoderun"):
                res = subprocess.run(["bash", str(ROOT / "bin" / f), "env"], capture_output=True, text=True)
                self.assertEqual(res.returncode, 0, res.stderr)
                self.assertNotIn("__GLX_VENDOR_LIBRARY_NAME", res.stdout)

    def test_23_airdrop_sender_is_valid_in_every_language(self):
        m = load_script("bin/mac-airdrop", self.tmp)
        calls = []
        m.notify = lambda *a: None
        m.subprocess = types.SimpleNamespace(Popen=lambda c, **k: calls.append(c), run=subprocess.run,
                                             check_output=subprocess.check_output, DEVNULL=subprocess.DEVNULL)
        photo = self.tmp / "photo.jpg"
        photo.touch()
        m.send_file(str(photo))
        ast.parse(calls[0][2])
        self.assertEqual(json.loads(calls[0][3])["file"], str(photo))

    def test_25_game_mode_asks_for_rights(self):
        out = subprocess.run(["grep", "-rlE", "sudo /usr/local/bin/mac-gamemode", "control-center", "extensions",
                              "gnome-control-center-overlay", "--include=*.c", "--include=*.js"],
                             cwd=ROOT, capture_output=True, text=True).stdout
        self.assertEqual(out, "")
        self.assertIn("polkit/io.github.macw1y.gamemode.policy", INSTALL)

    def test_25_timeout_wraps_a_real_program(self):
        self.assertNotRegex(INSTALL, r"timeout \d+ run_as_user")

    def test_25_snap_and_dpkg_names(self):
        src = (ROOT / "bin/mac-uninstall-app").read_text()
        a, b = src.index('    if "/snap/" in real_path'), src.index('    elif "/flatpak/"')
        import textwrap
        for path, want in (("/var/lib/snapd/desktop/applications/firefox_firefox.desktop", "firefox"), ("/snap/gimp/1/x.desktop", "gimp")):
            ns = {"real_path": path, "pkg_name": "", "os": os}
            exec(textwrap.dedent(src[a:b]), ns)
            self.assertEqual(ns["pkg_name"], want)
        expr = re.search(r"pkg_name = (res\.stdout\.split\(\": \"\).*)", src).group(1)
        for out, want in (("a, b: /usr/x", "a"), ("libfoo:amd64: /usr/x", "libfoo"), ("vim: /usr/x", "vim")):
            self.assertEqual(eval(expr, {"res": types.SimpleNamespace(stdout=out)}), want)

    def test_touchpad_daemon_waits_and_notices_unplugging(self):
        src = (ROOT / "touchpad/mac-touchpad-daemon.c").read_text(encoding="utf-8")
        self.assertIn("POLLHUP", src)
        self.assertNotIn("Error: Touchpad device not found", src)


if __name__ == "__main__":
    unittest.main()
