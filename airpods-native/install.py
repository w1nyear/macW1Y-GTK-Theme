#!/usr/bin/python3
"""Install or remove AirPods Native for the current user (no root needed).

  ./install.py --check      only report what is missing
  ./install.py              build and install
  ./install.py --uninstall  remove everything this script installed
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HOME = Path.home()
LIB = HOME / '.local/lib/airpods-native'
STATE = HOME / '.local/state/airpods-native'
MANIFEST = STATE / 'install-manifest.json'
UNITS = HOME / '.config/systemd/user'
EXTENSION_ID = 'airpods-native@local.fedora'
EXTENSION = HOME / '.local/share/gnome-shell/extensions' / EXTENSION_ID
GUARD = HOME / '.local/share/wireplumber/scripts/airpods-guard.lua'
WP_CONF = HOME / '.config/wireplumber/wireplumber.conf.d'
BUILD = HOME / '.cache/airpods-native/build'
SERVICES = ('airpods-native-observer.service', 'airpods-native-session.service')
SESSION_FILES = ('session.py', 'routing.py', 'intent_game.py', 'mpris_local.py')
TOOLS = {'pw-dump': 'pipewire-utils', 'pw-metadata': 'pipewire-utils', 'pw-play': 'pipewire-utils',
         'pactl': 'pulseaudio-utils', 'notify-send': 'libnotify', 'cargo': 'cargo',
         'gcc': 'gcc', 'pkg-config': 'pkgconf-pkg-config'}


def stop(message):
    sys.exit('Ошибка: ' + message)


def missing_packages():
    packages = {package for tool, package in TOOLS.items() if not shutil.which(tool)}
    if shutil.which('pkg-config') and subprocess.run(['pkg-config', '--exists', 'dbus-1']).returncode:
        packages.add('dbus-devel')
    try:
        from gi.repository import Gio  # noqa: F401
    except ImportError:
        packages.add('python3-gobject')
    return sorted(packages)


def adapter_usb_id(path):
    """The same lookup the observer does: USB vendor:product of hciN."""
    name = path.rsplit('/', 1)[-1]
    if not re.fullmatch(r'hci\d+', name):
        return None
    node = Path('/sys/class/bluetooth', name, 'device').resolve()
    for parent in (node, *node.parents):
        try:
            return '%s:%s' % ((parent / 'idVendor').read_text().strip().lower(),
                              (parent / 'idProduct').read_text().strip().lower())
        except OSError:
            continue
    return None


SUPPORTED_AIRPODS_PIDS = ('0x2024', '0x2027')
SUPPORTED_MODALIAS_PREFIXES = ('bluetooth:v004cp2024', 'bluetooth:v004cp2027')


def pkg_install_hint(packages):
    if shutil.which('apt-get'):
        apt_map = {
            'pipewire-utils': 'pipewire-bin',
            'libnotify': 'libnotify-bin',
            'pkgconf-pkg-config': 'pkg-config',
            'dbus-devel': 'libdbus-1-dev',
            'python3-gobject': 'python3-gi',
        }
        mapped = sorted({apt_map.get(p, p) for p in packages})
        return 'sudo apt install -y ' + ' '.join(mapped)
    if shutil.which('pacman'):
        pac_map = {
            'pipewire-utils': 'pipewire',
            'pulseaudio-utils': 'libpulse',
            'pkgconf-pkg-config': 'pkgconf',
            'dbus-devel': 'dbus',
            'python3-gobject': 'python-gobject',
            'cargo': 'rust',
        }
        mapped = sorted({pac_map.get(p, p) for p in packages})
        return 'sudo pacman -S --needed ' + ' '.join(mapped)
    return 'sudo dnf install ' + ' '.join(packages)


def find_pairs():
    """Paired AirPods Pro (USB-C: 0x2024 / 0x2027) with their adapter."""
    from gi.repository import Gio
    bus = Gio.bus_get_sync(Gio.BusType.SYSTEM)
    objects = bus.call_sync('org.bluez', '/', 'org.freedesktop.DBus.ObjectManager',
                            'GetManagedObjects', None, None, 0, 5000, None).unpack()[0]
    pairs = []
    for path, interfaces in sorted(objects.items()):
        device = interfaces.get('org.bluez.Device1')
        if not device or not device.get('Paired'):
            continue
        modalias = device.get('Modalias', '').lower()
        if not modalias.startswith(SUPPORTED_MODALIAS_PREFIXES):
            continue
        adapter = objects[device['Adapter']]['org.bluez.Adapter1']
        pairs.append({'radio': adapter['Address'].upper(), 'peer': device['Address'].upper(),
                      'name': device.get('Alias', 'AirPods'), 'adapter': adapter_usb_id(device['Adapter']),
                      'apple_id': 'v004c' in adapter.get('Modalias', '').lower()})
    return pairs


def choose_pair(args):
    if args.pair:
        radio, peer = args.pair.upper().split(',')
        return {'radio': radio, 'peer': peer, 'name': 'AirPods', 'adapter': args.adapter_id, 'apple_id': True}
    pairs = find_pairs()
    if not pairs:
        stop('не найдены сопряжённые AirPods Pro (0x2024 / 0x2027). Сначала подключите их в настройках Bluetooth.')
    if len(pairs) > 1:
        for number, pair in enumerate(pairs, 1):
            print(f"  {number}. {pair['name']} ({pair['peer']}) на адаптере {pair['radio']}")
        return pairs[int(input('Какие использовать? Номер: ')) - 1]
    return pairs[0]


def run(command, cwd, offline):
    command = command + (['--offline'] if offline else [])
    env = dict(os.environ, PLASMAPODS_PRIVATE_TRIAL_BUILD='1')
    if subprocess.run(command, cwd=cwd, env=env).returncode:
        stop('сборка не удалась, ничего не установлено.')


def build(adapter, offline):
    """Build both programs; the observer is pinned to the provider it was built with."""
    for name in ('provider', 'core'):
        shutil.rmtree(BUILD / name, ignore_errors=True)
        shutil.copytree(ROOT / name, BUILD / name, ignore=shutil.ignore_patterns('target'))
    run(['cargo', 'build', '--release', '--locked', '--bin', 'plasmapods',
         '--features', 'lab-combined-control', '--target-dir', str(BUILD / 'target-provider')],
        BUILD / 'provider', offline)
    provider = BUILD / 'target-provider/release/plasmapods'
    data = provider.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    target = STATE / f'controls-{digest[:12]}'
    source = BUILD / 'core/src/managed_provider.rs'
    text, pinned = re.subn(r'path:"[^"]*/controls-[0-9a-f]{12}",\s*digest:"[0-9a-f]{64}",bytes:\d+',
                           lambda _: f'path:{json.dumps(str(target))},\n    digest:"{digest}",bytes:{len(data)}',
                           source.read_text())
    selector = 'binding(s,&epoch,"0b05:17cb",family)'
    if pinned != 1 or text.count(selector) != 1:
        stop('исходники не совпадают с ожидаемыми, установка прервана.')
    source.write_text(text.replace(selector, f'binding(s,&epoch,"{adapter}",family)'))
    run(['cargo', 'build', '--release', '--locked', '--target-dir', str(BUILD / 'target-core')],
        BUILD / 'core', offline)
    return provider, target, BUILD / 'target-core/release/airpods-native-core'


def place(source, target, mode, manifest):
    """Copy one file, keeping a backup of anything that was there before."""
    target.parent.mkdir(parents=True, exist_ok=True)
    if str(target) not in manifest['files']:
        backup = None
        if target.exists() or target.is_symlink():
            backup = Path(manifest['backup']) / str(len(manifest['files']))
            backup.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, backup, follow_symlinks=False)
        manifest['files'][str(target)] = str(backup) if backup else None
        MANIFEST.write_text(json.dumps(manifest, indent=1))
    temporary = target.with_name(target.name + '.new')
    temporary.unlink(missing_ok=True)
    if isinstance(source, bytes):
        temporary.write_bytes(source)
    else:
        shutil.copyfile(source, temporary)
    temporary.chmod(mode)
    temporary.replace(target)


def systemctl(*args):
    subprocess.run(['systemctl', '--user', *args], check=False)


def install(args):
    missing = missing_packages()
    if missing:
        stop('не хватает пакетов. Выполните: ' + pkg_install_hint(missing))
    if not MANIFEST.exists() and (UNITS / SERVICES[0]).exists() and not args.force:
        stop('здесь уже есть установка AirPods Native, сделанная не этим скриптом. '
             'Запуск с --force заменит её, сохранив копии файлов.')
    pair = choose_pair(args)
    if not pair['adapter']:
        stop('поддерживаются только USB-адаптеры Bluetooth (встроенные обычно тоже USB).')
    if not pair['apple_id']:
        stop('компьютер не представляется устройством Apple. В /etc/bluetooth/main.conf в разделе '
             '[General] добавьте строку "DeviceID = bluetooth:004C:0000:0000", выполните '
             '"sudo systemctl restart bluetooth" и запустите установку снова.')
    print(f"""
Наушники: {pair['name']}, адаптер {pair['adapter']}.
Будет установлено только для вашего пользователя:
  * две службы systemd и программы в ~/.local;
  * расширение GNOME;
  * два правила WirePlumber. Одно из них ОТКЛЮЧАЕТ режим гарнитуры (hands-free)
    для всех Bluetooth-наушников: их микрофон в звонках перестанет работать.
  * WirePlumber будет перезапущен, звук прервётся на несколько секунд.
Удаление: ./install.py --uninstall
""")
    if not args.yes and input('Продолжить? [y/N] ').strip().lower() not in ('y', 'д', 'yes', 'да'):
        stop('отменено.')
    provider, provider_target, core = build(pair['adapter'], args.offline)

    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    manifest = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {
        'backup': str(STATE / 'backups' / time.strftime('install-%Y%m%d-%H%M%S')), 'files': {}}
    if not args.no_activate:
        systemctl('stop', *reversed(SERVICES))
    place(provider, provider_target, 0o755, manifest)
    link = STATE / 'paired-proximity'
    if str(link) not in manifest['files']:
        manifest['files'][str(link)] = None
        if link.is_symlink():
            manifest['link_before'] = os.readlink(link)
        MANIFEST.write_text(json.dumps(manifest, indent=1))
    link.unlink(missing_ok=True)
    link.symlink_to(provider_target.name)
    place(core, LIB / 'airpods-native-core', 0o755, manifest)
    for name in SESSION_FILES:
        place(ROOT / 'session' / name, LIB / name, 0o644, manifest)
    for name in SERVICES:
        place(ROOT / 'systemd' / name, UNITS / name, 0o644, manifest)
    for source in sorted((ROOT / 'gnome-extension').rglob('*')):
        if source.is_file():
            place(source, EXTENSION / source.relative_to(ROOT / 'gnome-extension'), 0o644, manifest)
    place(f"{pair['radio']} {pair['peer']}".encode(), STATE / 'automatic-pair', 0o600, manifest)
    place(ROOT / 'wireplumber/airpods-guard.lua', GUARD, 0o644, manifest)
    conf = (ROOT / 'wireplumber/90-airpods-guard.conf').read_text().replace(
        'AA_BB_CC_DD_EE_FF', pair['peer'].replace(':', '_'))
    place(conf.encode(), WP_CONF / '90-airpods-guard.conf', 0o644, manifest)
    place(ROOT / 'wireplumber/80-airpods-native-no-handsfree.conf',
          WP_CONF / '80-airpods-native-no-handsfree.conf', 0o644, manifest)

    if args.no_activate:
        print('Файлы установлены, службы не запускались (--no-activate).')
        return
    systemctl('daemon-reload')
    systemctl('restart', 'wireplumber.service')
    systemctl('enable', '--now', *SERVICES)
    print('\nГотово. Выйдите из сеанса, войдите снова и выполните:\n'
          f'  gnome-extensions enable {EXTENSION_ID}')


def uninstall(args):
    if not MANIFEST.exists():
        stop('этим скриптом ничего не устанавливалось.')
    manifest = json.loads(MANIFEST.read_text())
    if not args.no_activate:
        systemctl('disable', '--now', *reversed(SERVICES))
    for name, backup in manifest['files'].items():
        path = Path(name)
        path.unlink(missing_ok=True)
        if backup:
            shutil.copy2(backup, path, follow_symlinks=False)
    if manifest.get('link_before'):
        (STATE / 'paired-proximity').symlink_to(manifest['link_before'])
    for directory in (EXTENSION / 'icons', EXTENSION, LIB):
        try:
            directory.rmdir()
        except OSError:
            pass
    MANIFEST.unlink()
    shutil.rmtree(BUILD, ignore_errors=True)
    if not args.no_activate:
        systemctl('daemon-reload')
        systemctl('restart', 'wireplumber.service')
        restored = [name for name in SERVICES if manifest['files'].get(str(UNITS / name))]
        if restored:
            systemctl('enable', '--now', *restored)
    print('Удалено. Прежние файлы, если они были, возвращены на место.')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--check', action='store_true', help='только проверить, ничего не менять')
    parser.add_argument('--uninstall', action='store_true')
    parser.add_argument('--yes', action='store_true', help='не спрашивать подтверждение')
    parser.add_argument('--force', action='store_true', help='заменить установку, сделанную вручную')
    parser.add_argument('--offline', action='store_true', help='собирать без загрузки из сети')
    parser.add_argument('--no-activate', action='store_true', help='не трогать службы (для проверки)')
    parser.add_argument('--pair', help=argparse.SUPPRESS)
    parser.add_argument('--adapter-id', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if os.geteuid() == 0:
        stop('запускайте от своего пользователя, без sudo.')
    if args.uninstall:
        return uninstall(args)
    if args.check:
        missing = missing_packages()
        print('Пакеты: ' + ('не хватает ' + ' '.join(missing) + ' (' + pkg_install_hint(missing) + ')' if missing else 'всё есть'))
        for pair in ([] if 'python3-gobject' in missing else find_pairs()):
            print(f"AirPods: {pair['name']}; адаптер USB {pair['adapter']}; "
                  f"Apple DeviceID: {'есть' if pair['apple_id'] else 'НЕТ'}")
        return
    install(args)


if __name__ == '__main__':
    main()
