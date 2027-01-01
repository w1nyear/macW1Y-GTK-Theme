#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
destination=${1:?Вкажіть каталог результатів}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
build() {
    local name=$1 source=$2 packages=$3
    local flags
    flags=$(pkg-config --cflags --libs $packages)
    # pkg-config повертає окремі аргументи компілятора.
    gcc -shared -fPIC -O3 -Werror=implicit-function-declaration -Wl,-z,defs -o "$work/$name.so" "$root/$source" $flags -ldl -lm
}
build libmacpopover src/mac_popover.c 'gtk4 libadwaita-1 glib-2.0 gobject-2.0 gio-2.0'
build libgiomacw1y src/mac_gio_module.c 'gio-2.0 gobject-2.0 glib-2.0'
build libmac_terminal src/mac_terminal.c 'gtk4 libadwaita-1'
build libmac_memtrim src/mac_memtrim.c 'glib-2.0'
build libmac_nautilus src/mac_nautilus.c 'gtk4 libadwaita-1 gio-2.0'
build libmac_textedit src/mac_textedit.c 'gtk4 libadwaita-1 gio-2.0 cairo'
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-diskutility" "$root/src/mac_diskutility.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gio-2.0 json-glib-1.0 cairo) -lm
build libmac_nautilus_menu src/mac_nautilus_menu.c 'gtk4 libnautilus-extension-4 gio-2.0'
build libmac_settings gnome-control-center-overlay/libmac_settings.c 'glib-2.0 gio-2.0 gio-unix-2.0 json-glib-1.0 gtk4 libadwaita-1'
build libmac_extension_manager extension-manager/libmac_extension_manager.c 'glib-2.0 gio-2.0 gtk4 libadwaita-1'
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-liquid-benchmark" "$root/src/mac_liquid_benchmark.c" $(pkg-config --cflags --libs cairo) -lm
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-sound-play" "$root/src/mac_sound_play.c" $(pkg-config --cflags --libs gio-2.0 glib-2.0)
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-sound-daemon" "$root/src/mac_sound_daemon.c" $(pkg-config --cflags --libs gio-2.0 glib-2.0)
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-force-quit" "$root/src/mac_force_quit.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gio-2.0 json-glib-1.0)
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-activity-monitor" "$root/src/mac_activity_monitor.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gio-2.0 gio-unix-2.0 cairo json-glib-1.0) -lm
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-clock" "$root/src/mac_clock.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gio-2.0 gio-unix-2.0 cairo json-glib-1.0) -lm
gcc -O3 -flto -Werror=implicit-function-declaration -o "$root/bin/mac-icon-style" "$root/control-center/mac-icon-style.c" $(pkg-config --cflags --libs gdk-pixbuf-2.0) -lm
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-notes" "$root/src/mac_notes.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gio-2.0 gio-unix-2.0 cairo json-glib-1.0) -lm
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-calculator" "$root/src/mac_calculator.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gio-2.0 gio-unix-2.0 cairo json-glib-1.0) -lm
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-mail" "$root/src/mac_mail.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gmodule-2.0 gio-unix-2.0 json-glib-1.0 sqlite3) -lm
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-archive-utility" "$root/src/mac_archive_utility.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gio-2.0 libarchive)
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-preview" "$root/src/mac_preview.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gio-2.0 gdk-pixbuf-2.0 cairo) -ldl -lm
gcc -O3 -Werror=implicit-function-declaration -o "$root/bin/mac-time-machine" "$root/src/mac_time_machine.c" $(pkg-config --cflags --libs gtk4 libadwaita-1 gio-2.0 json-glib-1.0 cairo) -lm
mkdir -p "$destination"
cp "$work/"*.so "$destination/"
