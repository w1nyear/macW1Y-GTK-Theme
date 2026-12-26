"""Behavioural checks for confirmations, AirDrop modes and clipboard history."""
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


class SafetyRegressions(unittest.TestCase):
    def setUp(self):
        self._home = os.environ.get("HOME")
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)

    def tearDown(self):
        os.environ["HOME"] = self._home or "/"
        self._tmp.cleanup()

    def test_nothing_runs_without_confirmation(self):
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
        apps = pathlib.Path(m.APPS_DIR)
        apps.mkdir(parents=True, exist_ok=True)
        m.sync = lambda: None
        m.wait_for_file_ready = lambda *a, **k: True
        for answer, executed in ((1, False), (0, True), (None, False)):
            for func, name in ((m.install_shell_script, "setup-demo.sh"), (m.install_binary_installer, "demo.run"),
                               (m.install_batch_script, "demo.bat")):
                calls = []

                def run(cmd, **k):
                    calls.append(cmd)
                    if cmd[0] == "zenity" and answer is None:
                        raise FileNotFoundError("zenity")
                    return types.SimpleNamespace(returncode=answer if cmd[0] == "zenity" else 0, stdout="", stderr="")
                m.subprocess = types.SimpleNamespace(run=run, Popen=lambda c, **k: calls.append(c), DEVNULL=None, PIPE=None)
                m.time = types.SimpleNamespace(sleep=lambda s: None, time=lambda: 0)
                f = apps / name
                f.write_text("#!/bin/sh\n")
                func(str(f))
                self.assertEqual(calls[0][0], "zenity")
                ran = [c for c in calls if c[0] not in ("zenity", "notify-send")]
                self.assertEqual(bool(ran), executed, (name, answer, calls))
                if not executed:
                    self.assertTrue(f.exists(), "a declined file stays where it was")

    def test_airdrop_script_is_valid_for_any_file_name(self):
        m = load_script("bin/mac-airdrop", self.tmp)
        calls = []
        m.notify = lambda *a: None
        m.subprocess = types.SimpleNamespace(Popen=lambda c, **k: calls.append(c), run=subprocess.run,
                                             check_output=subprocess.check_output, DEVNULL=subprocess.DEVNULL)
        odd_name = self.tmp / "a'+__import__('os').getcwd()+'.jpg"
        odd_name.touch()
        m.send_file(str(odd_name))
        code, params = calls[0][2], json.loads(calls[0][3])
        ast.parse(code)
        self.assertEqual(params["file"], str(odd_name))
        self.assertNotIn("getcwd", code)

    def test_airdrop_contacts_mode_never_opens_the_receiver(self):
        m = load_script("bin/mac-airdrop", self.tmp)
        calls = []
        m.notify = lambda *a: None
        m.stop_daemon = lambda: None
        m.subprocess = types.SimpleNamespace(Popen=lambda c, **k: calls.append(c) or types.SimpleNamespace(pid=999999),
                                             run=subprocess.run, check_output=subprocess.check_output, DEVNULL=None)
        self.assertEqual(m.load_config()["mode"], "off")
        m.save_config({"mode": "contacts"})
        self.assertEqual(m.start_daemon(), (False, None))
        m.set_mode("contacts")
        self.assertEqual(calls, [])
        m.set_mode("everyone")
        self.assertEqual(len(calls), 1)
        ast.parse(calls[0][2])

    def test_clipboard_history_skips_passwords(self):
        src = (ROOT / "extensions/appmenu@ChathurangaBW.github.io/clipboardDialog.js").read_text(encoding="utf-8")
        cls = src[src.index("class ClipboardStore {"):]
        cls = cls[:cls.index("\n}\n") + 3]
        js = """
let clip={mimes:[],text:''}; const saved=[];
const GLib={file_test:()=>false,FileTest:{},timeout_add:()=>1,PRIORITY_DEFAULT:0,SOURCE_REMOVE:false};
const Meta={SelectionType:{}}, Gio={}, HISTORY_FILE='', IMAGES_DIR='', MAX_HISTORY_ITEMS=80;
const global={display:{get_selection:()=>null}};
const St={ClipboardType:{},Clipboard:{get_default:()=>({get_mimetypes:()=>clip.mimes,get_text:(_t,cb)=>cb(null,clip.text)})}};
const t=(k,f)=>f, tf=(k,a,f)=>f;
""" + cls + """
const s=new ClipboardStore();
const copy=(text,extra=[])=>{clip={mimes:['text/plain',...extra],text};s._captureCurrent();};
copy('hello'); copy('S3cret',['x-kde-passwordManagerHint']);
const p='x'.repeat(40); copy(p+'A'); copy(p+'B');
console.log(JSON.stringify(s.getItems().map(i=>i.text)));
"""
        res = subprocess.run(["node", "-e", js], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout), ["x" * 40 + "B", "x" * 40 + "A", "hello"])

    EVAL_EXT = ROOT / "extensions/eval-helper@mactheme/extension.js"

    def test_shell_code_execution_is_not_exported(self):
        src = self.EVAL_EXT.read_text(encoding="utf-8")
        iface = src[src.index("const EvalIface = `"):src.index("</node>`;")]
        self.assertNotIn('name="Eval"', iface)
        self.assertIn("unix::uid') === 0", src)
        users = subprocess.run(["grep", "-rlE", r"EvalHelper\.Eval\b|\"Eval\"", "bin", "control-center",
                                "gnome-control-center-overlay", "rust", "src", "--include=*", "-I"],
                               cwd=ROOT, capture_output=True, text=True).stdout.split()
        self.assertEqual(sorted(users), ["bin/macW1Y", "bin/test-macw1y-animations.py"])

    def test_shell_methods(self):
        src = self.EVAL_EXT.read_text(encoding="utf-8")
        body = src[src.index("                ToggleLaunchpad: () => {"):src.index("                ShowEmptyTrashDialog: () => {")]
        for name in ("ToggleLaunchpad", "ToggleClipboard", "SetPureBlurMode", "SetGraphicsProfile", "SetLocale",
                     "SetKioskMode", "GetActiveExtensions", "ClearAnimationCache", "StopSetupWizard"):
            self.assertIn(f'<method name="{name}">', src)
        js = """
const log=[]; const env={};
const GLib={setenv:(k,v)=>{env[k]=v;},get_home_dir:()=>'/x'};
const Meta={TabList:{NORMAL:0},WindowType:{NORMAL:0}};
const win={get_window_type:()=>0,minimize:()=>log.push('min')};
globalThis.display=null; const global={display:{get_tab_list:()=>[win]}};
const Main={panel:{show:()=>log.push('show'),hide:()=>log.push('hide')},overview:{hide(){}},
  extensionManager:{_extensions:new Map([['a',{state:1,uuid:'a@b'}],['b',{state:2,uuid:'off@b'}],['c',{state:1,uuid:'c@d'}]])}};
const MacAnimationCache={clear:()=>log.push('clear')}, MacSetupWizard={stopSetupWizard:()=>log.push('stop')};
const GRAPHICS_PROFILES=['high','balanced','performance','eco'];
globalThis.toggleMacApplications=()=>log.push('pad');
const m={""" + body + """};
const r=[m.ToggleClipboard(),m.ToggleLaunchpad(),m.ToggleLaunchpad(),m.SetGraphicsProfile('eco'),m.SetGraphicsProfile("x';y"),
 m.SetLocale('uk','uk_UA.UTF-8','uk:en'),m.SetLocale("uk');z('",'uk_UA.UTF-8','uk:en'),m.SetLocale('uk','a b','uk'),
 m.SetPureBlurMode(true),m.SetKioskMode(true),m.SetKioskMode(false),m.ClearAnimationCache(),m.StopSetupWizard()];
console.log(JSON.stringify({r,log,env,ext:m.GetActiveExtensions(),p:globalThis._macGraphicsProfile,l:globalThis._macModpackLocale}));
"""
        res = subprocess.run(["node", "-e", js], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        out = json.loads(res.stdout)
        self.assertEqual(out["r"], [False, True, True, True, False, True, False, False, True, True, True, True, True])
        self.assertEqual(out["log"], ["pad", "hide", "min", "show", "clear", "stop"])
        self.assertEqual(out["env"], {"LANG": "uk_UA.UTF-8", "LANGUAGE": "uk:en", "LC_MESSAGES": "uk_UA.UTF-8"})
        self.assertEqual((out["ext"], out["p"], out["l"]), ("a@b\nc@d", "eco", "uk"))

    def test_extension_lock_matches_the_sources(self):
        guard = load_script("bin/mac-extension-guard", self.tmp)
        lock = json.loads((ROOT / "config/extensions.lock.json").read_text(encoding="utf-8"))["extensions"]
        if list((ROOT / "extensions").glob("*/__pycache__")):
            self.skipTest("extensions contain local __pycache__")
        wrong = [u for u, i in lock.items() if guard.dir_hash(str(ROOT / "extensions" / u)) != i["sha256"]]
        self.assertEqual(wrong, [])

    def test_verbose_boot_keeps_foreign_kernel_parameters(self):
        src = (ROOT / "bin/mac-boot-config").read_text(encoding="utf-8")
        ns = {"re": re}
        exec(src[src.index("def update_cmdline("):src.index("def set_grub(")], ns)
        edit = ns["update_cmdline"]
        conf = 'A=1\nGRUB_CMDLINE_LINUX_DEFAULT="quiet splash resume=UUID=ab cryptdevice=/dev/x:y nvidia-drm.modeset=1 loglevel=3"\nB=2\n'
        on = edit(conf, ["quiet"], ["splash", "systemd.show_status=1", "loglevel=4"])
        off = edit(on, ["systemd.show_status"], ["quiet", "splash", "loglevel=3"])
        for text in (on, off):
            self.assertIn("resume=UUID=ab cryptdevice=/dev/x:y nvidia-drm.modeset=1", text)
            self.assertEqual(text.count("splash"), 1)
            self.assertTrue(text.startswith("A=1\n") and text.endswith("B=2\n"))
        self.assertNotIn("quiet", on)
        self.assertNotIn("show_status", off)
        self.assertIn("'a=1 q'", edit("GRUB_CMDLINE_LINUX_DEFAULT='a=1'\n", [], ["q"]))
        self.assertIn('="q"', edit("X=1", [], ["q"]))
        self.assertNotIn('"GRUB_CMDLINE_LINUX_DEFAULT=.*"', src)

    def _fake_cpu(self, driver, governors, hw_max):
        freq = self.tmp / driver / "cpu0/cpufreq"
        freq.mkdir(parents=True)
        for name, value in (("cpuinfo_max_freq", hw_max), ("cpuinfo_min_freq", 400000), ("scaling_driver", driver),
                            ("scaling_available_governors", governors), ("scaling_governor", "old"),
                            ("scaling_max_freq", 1), ("scaling_min_freq", 1)):
            (freq / name).write_text(f"{value}\n")
        return freq

    def test_game_mode_follows_the_real_cpu(self):
        m = load_script("bin/mac-gamemode", self.tmp)
        for driver, governors, epp, expected in (
                ("acpi-cpufreq", "conservative ondemand userspace powersave performance schedutil", "balance_power", "schedutil"),
                ("amd-pstate", "performance schedutil powersave", "performance", "performance"),
                ("amd-pstate-epp", "performance powersave", "balance_power", "powersave"),
                ("intel_pstate", "performance powersave", "performance", "powersave"),
                ("odd-driver", "userspace powersave", "balance_power", "old")):
            freq = self._fake_cpu(driver, governors, 5700000)
            m.CPU_ROOT = str(self.tmp / driver)
            m.set_cpu_freq("powersave", epp)
            self.assertEqual((freq / "scaling_governor").read_text().strip(), expected, driver)
            self.assertEqual((freq / "scaling_max_freq").read_text().strip(), "5700000")
            m.set_cpu_freq("powersave", epp, max_share=m.REDUCED_RANGE)
            self.assertEqual((freq / "scaling_max_freq").read_text().strip(), "4218000")
        cpus = self.tmp / "cpus"
        cpus.write_text("0-3,8\n")
        self.assertEqual(m.read_cpu_list(str(cpus)), {0, 1, 2, 3, 8})
        self.assertEqual(m.read_cpu_list(str(self.tmp / "none")), set())

    def test_boot_update_touches_only_what_was_installed(self):
        text = (ROOT / "install.sh").read_text(encoding="utf-8")
        block = text[text.index('if [ "${1:-}" = "--mac-update" ]; then'):]
        block = block[:block.index("    exit 0\nfi\n") + len("    exit 0\nfi\n")]
        r = self.tmp / "root"
        block = re.sub(r"(?<![\w}$\"/.])/(usr|etc|home)(?=/)", rf"{r}/\1", block).replace('"/usr/', f'"{r}/usr/')
        block = re.sub(r'SRC_ROOT="\$\(cd .*', f'SRC_ROOT="{self.tmp}/src"', block)
        src, ext = self.tmp / "src", ".local/share/gnome-shell/extensions"
        for f in ("bin/mac-tool", "bin/steam", "bin/wine", "bin/gnome-shell", "lib/libmac_x.so", "lib/libmac_y.so", "version",
                  "extensions/eval-helper@mactheme/a.js", "extensions/new@x/b.js", "config/extensions.lock.json", "systemd/m.service"):
            (src / f).parent.mkdir(parents=True, exist_ok=True)
            (src / f).write_text("new")
        for f in ("usr/local/bin/steam", "usr/local/bin/gnome-shell", "usr/local/lib/libmac_x.so", "usr/lib/keep",
                  f"home/root/{ext}/eval-helper@mactheme/a.js", f"home/daemon/{ext}/other@x/a.js"):
            (r / f).parent.mkdir(parents=True, exist_ok=True)
            (r / f).write_text("old")
        res = run_bash('runuser(){ echo "as $2"; shift 3; "$@"; }; chown(){ :; }; set -- --mac-update\n' + block)
        self.assertEqual(res.returncode, 0, res.stderr)
        read = lambda f: (r / f).read_text() if (r / f).exists() else None
        self.assertEqual([read(f"usr/local/bin/{b}") for b in ("mac-tool", "steam", "wine", "gnome-shell")], ["new", "new", None, "old"])
        self.assertEqual([read(f"usr/local/lib/{b}") for b in ("libmac_x.so", "libmac_y.so")], ["new", None])
        self.assertEqual(read("usr/lib/libmac_x.so"), None)
        self.assertEqual([read(f"home/root/{ext}/{f}") for f in ("eval-helper@mactheme/a.js", "new@x/b.js")], ["new", "new"])
        self.assertFalse((r / f"home/daemon/{ext}/new@x").exists(), "users without macW1Y are left alone")

    def test_boot_update_is_attempted_once(self):
        m = load_script("bin/mac-update-checker", self.tmp)
        m.SYS_DIR, m.PENDING_SYS_FILE, m.STAGED_DIR = self.tmp, self.tmp / "pending.json", self.tmp / "staged"
        m.STAGED_DIR.mkdir()
        (m.STAGED_DIR / "install.sh").write_text("exit 0\n")
        m.PENDING_SYS_FILE.write_text("{}")
        m.clear_fake_update = lambda: None
        state = {}

        class Hang(Exception):
            pass

        def popen(*a, **k):
            state["pending"] = m.PENDING_SYS_FILE.exists()
            raise Hang
        m.subprocess = types.SimpleNamespace(run=lambda *a, **k: None, Popen=popen, DEVNULL=None)
        with self.assertRaises(Hang):
            m.boot_apply()
        self.assertFalse(state["pending"], "a hung update must not start again on every boot")
        self.assertIn("chown -R root:root {STAGED_DIR}", (ROOT / "bin/mac-update-checker").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
