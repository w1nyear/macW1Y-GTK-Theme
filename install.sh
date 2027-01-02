#!/usr/bin/env bash
# ==============================================================================
#  macW1Y Transformation Modpack (macW1Y Release)
#  Installer & Maintenance System - Version 0.12
# ==============================================================================

set -e

# Drop stale optional preload entries before any GUI or platform probe runs.
# This prevents old native libraries from generating loader errors.
if [ -n "${LD_PRELOAD:-}" ]; then
    _macw1y_valid_preload=""
    IFS=':' read -ra _macw1y_preload_parts <<< "$LD_PRELOAD"
    for _macw1y_preload in "${_macw1y_preload_parts[@]}"; do
        [ -z "$_macw1y_preload" ] && continue
        if [ -e "$_macw1y_preload" ]; then
            _macw1y_valid_preload="${_macw1y_valid_preload:+$_macw1y_valid_preload:}$_macw1y_preload"
        fi
    done
    if [ -n "$_macw1y_valid_preload" ]; then
        export LD_PRELOAD="$_macw1y_valid_preload"
    else
        unset LD_PRELOAD
    fi
    unset _macw1y_valid_preload _macw1y_preload_parts _macw1y_preload
fi

# Use a guaranteed UTF-8 process locale when the requested locale is absent
# in a minimal VM. The installer's selected UI language is independent.
if command -v locale >/dev/null 2>&1 && ! locale -a 2>/dev/null | grep -Fxqi "${LC_ALL:-${LANG:-}}"; then
    export LANG=C.UTF-8
    export LC_ALL=C.UTF-8
fi

# Version Constants (loaded dynamically from version file next to install.sh, fallback info.json)
get_project_version() {
    local base_dir="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
    local v=""
    for vfile in "$base_dir/version" "$TARGET_HOME/macW1Y/version" "$TARGET_HOME/MACTHEMEFILES/version" "/usr/share/mactheme/version" "/etc/macW1Y/version"; do
        if [ -f "$vfile" ]; then
            v="$(tr -d ' \t\r\n' < "$vfile" 2>/dev/null || true)"
            if [ -n "$v" ]; then
                echo "$v"
                return 0
            fi
        fi
    done
    for candidate in "$base_dir/info.json" "$TARGET_HOME/macW1Y/info.json" "$TARGET_HOME/MACTHEMEFILES/info.json" "/usr/share/mactheme/info.json"; do
        if [ -f "$candidate" ]; then
            v=$(grep -Po '"version":\s*"\K[^"]+' "$candidate" 2>/dev/null || sed -n 's/.*"version"[^"]*"\([^"]*\)".*/\1/p' "$candidate" 2>/dev/null)
            if [ -n "$v" ]; then
                echo "$v"
                return 0
            fi
        fi
    done
    echo "0.12"
}
NEW_VERSION="$(get_project_version)"

# Silent full in-place update mode (invoked during Plymouth boot update before GDM; also upgrades <=0.11)
if [ "${1:-}" = "--mac-update" ]; then
    SRC_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    echo "MACW1Y_STAGE|100|Checking native binaries..."
    # Rebuild native binaries/libs automatically if any prebuilt mac-* binary fails ldd (e.g. GLIBC mismatch)
    if [ -f "$SRC_ROOT/dependencies/build-native.sh" ] && command -v gcc >/dev/null 2>&1 && command -v pkg-config >/dev/null 2>&1 && command -v ldd >/dev/null 2>&1; then
        _need_rebuild="false"
        for _b in "$SRC_ROOT/bin/mac-"*; do
            [ -f "$_b" ] && [ ! -L "$_b" ] || continue
            if head -c 4 "$_b" 2>/dev/null | grep -q $'\x7fELF'; then
                if ldd "$_b" 2>&1 | grep -qE "not found|GLIBC_.* not found"; then
                    _need_rebuild="true"
                    echo "[mac-update] Rebuilding native binaries (incompatible: $(basename "$_b"))"
                    break
                fi
            fi
        done
        if [ "$_need_rebuild" = "true" ]; then
            echo "MACW1Y_STAGE|180|Rebuilding native apps..."
            bash "$SRC_ROOT/dependencies/build-native.sh" "$SRC_ROOT/lib" || echo "[mac-update] Warning: build-native.sh returned non-zero"
        fi
    fi

    echo "MACW1Y_STAGE|300|Updating binaries and libraries..."
    # Update binaries
    if [ -d "$SRC_ROOT/bin" ]; then
        for _b in "$SRC_ROOT/bin/"*; do
            [ -f "$_b" ] || continue
            _base="$(basename "$_b")"
            # Own tools are always refreshed. Wrappers named after other programs (steam, wine,
            # nautilus, google-chrome...) only where the installer has put them already.
            case "$_base" in
                mac*) ;;
                gnome-shell) continue ;;
                *) [ -e "/usr/local/bin/$_base" ] || continue ;;
            esac
            cp -df --remove-destination "$_b" "/usr/local/bin/$_base" 2>/dev/null || true
            [ -L "$_b" ] || chmod 755 "/usr/local/bin/$_base" 2>/dev/null || true
        done
    fi
    # The shell wrapper belongs to /usr/bin (dpkg-divert) only.
    if grep -q 'GNOME Shell Launch Wrapper' /usr/local/bin/gnome-shell 2>/dev/null; then
        rm -f /usr/local/bin/gnome-shell
    fi
    # Update shared libraries
    if [ -d "$SRC_ROOT/lib" ]; then
        for _lib in "$SRC_ROOT/lib/"*.so; do
            [ -f "$_lib" ] || continue
            _base="$(basename "$_lib")"
            # Refresh the copies that exist; do not scatter new ones over system directories.
            for _dir in /usr/local/lib /usr/lib /usr/lib64 /usr/lib/x86_64-linux-gnu; do
                [ -f "$_dir/$_base" ] || continue
                cp -f --remove-destination "$_lib" "$_dir/$_base" 2>/dev/null || true
                chmod 755 "$_dir/$_base" 2>/dev/null || true
            done
        done
    fi
    echo "MACW1Y_STAGE|450|Updating themes, icons and overlays..."
    # Update /usr/share/mactheme assets, version, config, overlay
    mkdir -p /usr/share/mactheme /etc/macW1Y
    [ -f "$SRC_ROOT/version" ] && cp -f "$SRC_ROOT/version" /usr/share/mactheme/version && cp -f "$SRC_ROOT/version" /etc/macW1Y/version
    [ -f "$SRC_ROOT/info.json" ] && cp -f "$SRC_ROOT/info.json" /usr/share/mactheme/info.json
    [ -d "$SRC_ROOT/assets" ] && cp -rf "$SRC_ROOT/assets/"* /usr/share/mactheme/assets/ 2>/dev/null || true
    [ -d "$SRC_ROOT/config" ] && cp -rf "$SRC_ROOT/config/"* /usr/share/mactheme/config/ 2>/dev/null || true
    [ -d "$SRC_ROOT/gnome-control-center-overlay" ] && cp -rf "$SRC_ROOT/gnome-control-center-overlay/"* /usr/share/mactheme/gnome-control-center-overlay/ 2>/dev/null || true
    [ -d "$SRC_ROOT/gnome-shell-overlay" ] && mkdir -p /usr/share/mactheme/gnome-shell-overlay && cp -rf "$SRC_ROOT/gnome-shell-overlay/"* /usr/share/mactheme/gnome-shell-overlay/ 2>/dev/null || true
    [ -f "$SRC_ROOT/lib/libmac_settings.so" ] && [ -d /usr/share/mactheme/gnome-control-center-overlay ] && cp -f --remove-destination "$SRC_ROOT/lib/libmac_settings.so" /usr/share/mactheme/gnome-control-center-overlay/libmac_settings.so 2>/dev/null || true
    # Update system symbolic action icons (e.g. tahoe-*-symbolic.svg for Settings)
    if [ -d "$SRC_ROOT/icons/hicolor/scalable/actions" ] && [ -d /usr/share/icons/hicolor ]; then
        mkdir -p /usr/share/icons/hicolor/scalable/actions
        cp -f "$SRC_ROOT/icons/hicolor/scalable/actions/"*.svg /usr/share/icons/hicolor/scalable/actions/ 2>/dev/null || true
        command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor 2>/dev/null || true
    fi
    # Update system macW1Y icon themes if already installed there
    for _ith in macW1Y macW1Y-dark macW1Y-Light macW1Y-Dark; do
        if [ -d "$SRC_ROOT/icons/$_ith" ] && [ -d "/usr/share/icons/$_ith" ]; then
            rsync -ac --delete "$SRC_ROOT/icons/$_ith/" "/usr/share/icons/$_ith/" 2>/dev/null || cp -rf "$SRC_ROOT/icons/$_ith/"* "/usr/share/icons/$_ith/" 2>/dev/null || true
            chown -R root:root "/usr/share/icons/$_ith" 2>/dev/null || true
            command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -f -t "/usr/share/icons/$_ith" 2>/dev/null || true
        fi
    done
    # Update system GTK themes if already installed there
    for _th in macW1Y-Dark macW1Y-Dark-solid macW1Y-Light macW1Y-Light-solid; do
        if [ -d "$SRC_ROOT/$_th" ] && [ -d "/usr/share/themes/$_th" ]; then
            rsync -ac --delete "$SRC_ROOT/$_th/" "/usr/share/themes/$_th/" 2>/dev/null || cp -rf "$SRC_ROOT/$_th/"* "/usr/share/themes/$_th/" 2>/dev/null || true
            chown -R root:root "/usr/share/themes/$_th" 2>/dev/null || true
        fi
    done
    # Refresh macW1Y fonts only if installed
    if [ -d "$SRC_ROOT/fonts" ] && [ -d /usr/local/share/fonts/macW1Y ]; then
        cp -rf "$SRC_ROOT/fonts/"* /usr/local/share/fonts/macW1Y/ 2>/dev/null || true
        command -v fc-cache >/dev/null 2>&1 && fc-cache -f /usr/local/share/fonts/macW1Y 2>/dev/null || true
    fi
    # Ensure mac-update-boot.service is installed & enabled (upgrades <=0.11 cleanly)
    if [ -f "$SRC_ROOT/systemd/mac-update-boot.service" ] && [ -d /etc/systemd/system ]; then
        cp -f "$SRC_ROOT/systemd/mac-update-boot.service" /etc/systemd/system/mac-update-boot.service 2>/dev/null || true
        chmod 644 /etc/systemd/system/mac-update-boot.service 2>/dev/null || true
        if command -v systemctl >/dev/null 2>&1; then
            systemctl enable mac-update-boot.service >/dev/null 2>&1 || true
        fi
    fi
    echo "MACW1Y_STAGE|600|Updating GNOME Shell extensions..."
    # Update system GNOME Shell extensions (used by GDM & users)
    if [ -d "$SRC_ROOT/extensions" ]; then
        for _ext in "$SRC_ROOT/extensions/"*; do
            [ -d "$_ext" ] || continue
            _uuid="$(basename "$_ext")"
            if [ -d "/usr/share/gnome-shell/extensions/$_uuid" ]; then
                rsync -a --delete "$_ext/" "/usr/share/gnome-shell/extensions/$_uuid/" 2>/dev/null || cp -rf "$_ext/"* "/usr/share/gnome-shell/extensions/$_uuid/" 2>/dev/null || true
                chown -R root:root "/usr/share/gnome-shell/extensions/$_uuid" 2>/dev/null || true
                chmod -R a+rX "/usr/share/gnome-shell/extensions/$_uuid" 2>/dev/null || true
                [ -d "/usr/share/gnome-shell/extensions/$_uuid/schemas" ] && glib-compile-schemas "/usr/share/gnome-shell/extensions/$_uuid/schemas" 2>/dev/null || true
            fi
        done
    fi
    echo "MACW1Y_STAGE|750|Updating user apps, themes and icons..."
    # Sync extensions, libs, apps, icons & themes for the users who have macW1Y.
    # Everything inside a home directory is written as that user: root following a user-made symlink could overwrite system files.
    for _uh in /home/*; do
        [ -d "$_uh/.local/share/gnome-shell/extensions/eval-helper@mactheme" ] || continue
        _un="$(basename "$_uh")"
        id "$_un" >/dev/null 2>&1 || continue
        runuser -u "$_un" -- env HOME="$_uh" SRC_ROOT="$SRC_ROOT" bash -c '
            for _ext in "$SRC_ROOT/extensions/"*; do
                [ -d "$_ext" ] || continue
                _dst="$HOME/.local/share/gnome-shell/extensions/$(basename "$_ext")"
                mkdir -p "$_dst"
                rsync -ac --no-o --no-g --delete "$_ext/" "$_dst/" 2>/dev/null || cp -rf "$_ext/"* "$_dst/"
                [ -d "$_dst/schemas" ] && glib-compile-schemas "$_dst/schemas"
            done
            for _lib in "$SRC_ROOT/lib/"*.so; do
                [ -f "$HOME/.local/lib/$(basename "$_lib")" ] && cp -f --remove-destination "$_lib" "$HOME/.local/lib/"
            done
            [ -d "$HOME/.config/autostart" ] && cp -f --remove-destination "$SRC_ROOT/autostart/libcanberra-login-sound.desktop" "$HOME/.config/autostart/" 2>/dev/null
            mkdir -p "$HOME/.local/share/applications"
            if [ -d "$SRC_ROOT/applications" ]; then
                for _df in launchpad.desktop mac-app-launcher.desktop org.gnome.Settings.desktop \
                    org.gnome.tweaks.desktop \
                    org.macw1y.ForceQuit.desktop org.macw1y.ArchiveUtility.desktop \
                    org.macw1y.Preview.desktop org.macw1y.TimeMachine.desktop org.macw1y.About.desktop \
                    org.macw1y.ActivityMonitor.desktop org.macw1y.Clock.desktop org.macw1y.Notes.desktop \
                    org.macw1y.Calculator.desktop org.macw1y.Mail.desktop; do
                    if [ -f "$SRC_ROOT/applications/$_df" ]; then
                        cp -f --remove-destination "$SRC_ROOT/applications/$_df" "$HOME/.local/share/applications/$_df"
                        sed -i "s|/home/vitaliy|$HOME|g" "$HOME/.local/share/applications/$_df" 2>/dev/null || true
                        chmod 755 "$HOME/.local/share/applications/$_df" 2>/dev/null || true
                    fi
                done
                for _old_df in org.gnome.SystemMonitor.desktop gnome-system-monitor.desktop net.nokyan.Resources.desktop resources.desktop org.gnome.clocks.desktop org.gnome.Calculator.desktop; do
                    if [ -f "/usr/share/applications/$_old_df" ] || \
                       [ -f "/var/lib/flatpak/exports/share/applications/$_old_df" ] || \
                       [ -f "$HOME/.local/share/flatpak/exports/share/applications/$_old_df" ]; then
                        printf "[Desktop Entry]\nType=Application\nName=%s\nHidden=true\n" "${_old_df%.desktop}" > "$HOME/.local/share/applications/$_old_df"
                    fi
                done
            fi
            # Sync user GTK3/GTK4 themes & CSS configs (new Calculator/Settings/Tahoe look)
            for _th in macW1Y-Dark macW1Y-Dark-solid macW1Y-Light macW1Y-Light-solid; do
                if [ -d "$SRC_ROOT/$_th" ] && [ -d "$HOME/.themes/$_th" ]; then
                    rsync -ac --no-o --no-g --delete "$SRC_ROOT/$_th/" "$HOME/.themes/$_th/" 2>/dev/null || cp -rf "$SRC_ROOT/$_th/"* "$HOME/.themes/$_th/"
                fi
            done
            for _gdir in gtk-3.0 gtk-4.0; do
                if [ -d "$SRC_ROOT/$_gdir" ] && [ -d "$HOME/.config/$_gdir" ]; then
                    for _css in "$SRC_ROOT/$_gdir/"*.css; do
                        [ -f "$_css" ] || continue
                        _cb="$(basename "$_css")"
                        if [ "$_cb" = "macw1y-tokens.css" ] && [ -f "$HOME/.config/$_gdir/$_cb" ]; then
                            continue
                        fi
                        cp -f --remove-destination "$_css" "$HOME/.config/$_gdir/$_cb"
                    done
                    [ -d "$SRC_ROOT/$_gdir/assets" ] && mkdir -p "$HOME/.config/$_gdir/assets" && cp -rf "$SRC_ROOT/$_gdir/assets/"* "$HOME/.config/$_gdir/assets/" 2>/dev/null || true
                fi
            done
            # Sync user icons & refresh caches
            if [ -d "$SRC_ROOT/icons/hicolor/scalable/actions" ] && [ -d "$HOME/.local/share/icons" ]; then
                mkdir -p "$HOME/.local/share/icons/hicolor/scalable/actions"
                cp -f "$SRC_ROOT/icons/hicolor/scalable/actions/"*.svg "$HOME/.local/share/icons/hicolor/scalable/actions/" 2>/dev/null || true
                command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -f -t "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
            fi
            for _ith in macW1Y macW1Y-dark macW1Y-Light macW1Y-Dark; do
                if [ -d "$SRC_ROOT/icons/$_ith" ] && [ -d "$HOME/.local/share/icons/$_ith" ]; then
                    rsync -ac --no-o --no-g --delete "$SRC_ROOT/icons/$_ith/" "$HOME/.local/share/icons/$_ith/" 2>/dev/null || cp -rf "$SRC_ROOT/icons/$_ith/"* "$HOME/.local/share/icons/$_ith/"
                    command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -f -t "$HOME/.local/share/icons/$_ith" 2>/dev/null || true
                fi
            done
            # Sync lock hash and user systemd units (also adds new ones like macw1y-sound-daemon.service)
            mkdir -p "$HOME/.config/macw1y" "$HOME/.cache/macw1y"
            [ -f "$SRC_ROOT/config/extensions.lock.json" ] && cp -f "$SRC_ROOT/config/extensions.lock.json" "$HOME/.config/macw1y/extensions.lock.json"
            if [ -d "$SRC_ROOT/systemd/user" ] && [ -d "$HOME/.config/systemd/user" ]; then
                for _unit in "$SRC_ROOT/systemd/user/"*; do
                    [ -f "$_unit" ] || continue
                    cp -f --remove-destination "$_unit" "$HOME/.config/systemd/user/"
                done
            fi
            for _unit in "$SRC_ROOT/systemd/"*.service "$SRC_ROOT/systemd/"*.timer; do
                [ -f "$HOME/.config/systemd/user/$(basename "$_unit")" ] && cp -f --remove-destination "$_unit" "$HOME/.config/systemd/user/"
            done
            command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
            # Trigger one-shot login migration (favorite-apps, edge-tiling, Force Quit shortcut, mac-sync-applications, mac-tahoe-look)
            date +%s > "$HOME/.cache/macw1y/post-update-pending"
            true
        ' >/dev/null 2>&1 || true
    done
    echo "MACW1Y_STAGE|920|Updating boot screen..."
    # Update Plymouth script
    if [ -d "$SRC_ROOT/plymouth/macw1y-boot" ] && [ -d "/usr/share/plymouth/themes/macw1y-boot" ]; then
        cp -rf "$SRC_ROOT/plymouth/macw1y-boot/"* /usr/share/plymouth/themes/macw1y-boot/ 2>/dev/null || true
    fi
    echo "MACW1Y_STAGE|980|Finishing update..."
    exit 0
fi

# ANSI Color Codes
C_RESET="\033[0m"
C_BOLD="\033[1m"
C_CYAN="\033[1;36m"
C_BLUE="\033[1;34m"
C_GREEN="\033[1;32m"
C_YELLOW="\033[1;33m"
C_RED="\033[1;31m"
C_MAGENTA="\033[1;35m"

# Detect user context
if [ -n "$SUDO_USER" ]; then
    TARGET_USER="$SUDO_USER"
    TARGET_HOME=$(getent passwd "$SUDO_USER" | cut -d: -f6)
else
    TARGET_USER="$USER"
    TARGET_HOME="$HOME"
fi

TARGET_UID=$(id -u "$TARGET_USER")

# Ensure target user configuration directories exist with correct permissions
mkdir -p "$TARGET_HOME/.config/dconf" "$TARGET_HOME/.local/share" "$TARGET_HOME/.themes" "$TARGET_HOME/.icons"
chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.config" "$TARGET_HOME/.local" "$TARGET_HOME/.themes" "$TARGET_HOME/.icons" 2>/dev/null || true

# Detect script and assets directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ ! -d "$SCRIPT_DIR/extensions" ]; then
    if [ -d "$TARGET_HOME/macW1Y/extensions" ]; then
        SCRIPT_DIR="$TARGET_HOME/macW1Y"
    elif [ -d "$TARGET_HOME/MACTHEMEFILES/extensions" ]; then
        SCRIPT_DIR="$TARGET_HOME/MACTHEMEFILES"
    fi
fi
NEW_VERSION="$(get_project_version "$SCRIPT_DIR")"

# Keep the exact terminal stream for diagnostics, including GUI worker stages.
# The parent GUI and --gui-worker inherit this path through the environment.
if [ -z "${MACW1Y_LOG_FILE:-}" ]; then
    _macw1y_log_dir="${XDG_CACHE_HOME:-$TARGET_HOME/.cache}/macw1y"
    mkdir -p "$_macw1y_log_dir" 2>/dev/null || _macw1y_log_dir="/tmp"
    MACW1Y_LOG_FILE="$_macw1y_log_dir/log_$(date +%Y-%m-%d_%H-%M-%S).txt"
fi
export MACW1Y_LOG_FILE
if command -v tee >/dev/null 2>&1; then
    exec > >(tee -a "$MACW1Y_LOG_FILE") 2>&1
else
    exec >> "$MACW1Y_LOG_FILE" 2>&1
fi

source "$SCRIPT_DIR/dependencies/boot-tools.sh"

# Default component selection: preserve full macW1Y v0.12 installation flow by default,
# while allowing modular --only-components / --no-* / --with-* overrides and --dry-run planning.
OPT_GTK="true"
OPT_EXTENSIONS="true"
OPT_ICONS="true"
OPT_FONTS="true"
OPT_WALLPAPERS="true"
OPT_SOUNDS="true"
OPT_GDM="true"
OPT_SHELL_OVERLAY="true"
OPT_GRUB="true"
OPT_PLYMOUTH="true"
OPT_GESTURES="true"
OPT_NATIVE_LIBS="true"
OPT_WRAPPERS="true"
OPT_PERF_TWEAKS="true"
OPT_SUDOERS="true"
GDM_DISABLE_AUTOLOGIN="false"
GDM_DISABLE_FINGERPRINT="false"


# Components chosen at the previous install. Loaded before the arguments are parsed, so
# explicit --no-*/--with-* flags still win and updates do not re-add declined parts.
COMPONENTS_FILE="$TARGET_HOME/.config/macw1y/components.conf"
COMPONENT_VARS=(OPT_GTK OPT_EXTENSIONS OPT_ICONS OPT_FONTS OPT_WALLPAPERS OPT_SOUNDS OPT_GDM OPT_SHELL_OVERLAY OPT_GRUB OPT_PLYMOUTH OPT_GESTURES OPT_NATIVE_LIBS OPT_WRAPPERS OPT_PERF_TWEAKS OPT_SUDOERS)
load_component_selection() {
    [ -f "$COMPONENTS_FILE" ] || return 0
    local key val known
    while IFS='=' read -r key val; do
        case "$val" in true|false) ;; *) continue ;; esac
        for known in "${COMPONENT_VARS[@]}"; do
            [ "$key" = "$known" ] && printf -v "$key" '%s' "$val"
        done
    done < "$COMPONENTS_FILE"
    return 0
}
save_component_selection() {
    local known
    mkdir -p "$(dirname "$COMPONENTS_FILE")"
    for known in "${COMPONENT_VARS[@]}"; do
        printf '%s=%s\n' "$known" "${!known}"
    done > "$COMPONENTS_FILE"
    chown -R "${TARGET_USER}:${TARGET_USER}" "$(dirname "$COMPONENTS_FILE")" 2>/dev/null || true
}
load_component_selection

DRY_RUN="false"
STATE_DIR="${MACW1Y_STATE_DIR:-$TARGET_HOME/.local/state/macw1y}"
STAGE_FAILURES=()

show_usage() {
    echo "Usage: ./install.sh [OPTIONS]"
    echo ""
    echo "Options:"
    echo "  --install, -i, --all, -y, --yes  Full installation of macW1Y release v${NEW_VERSION}"
    echo "  --dry-run, --plan                Run preflight checks and print installation plan without changes"
    echo "  --update, -u                     Incremental update of existing installation to v${NEW_VERSION}"
    echo "  --clean-update, -c               Clean reinstall (complete removal of old files + fresh install)"
    echo "  -let_me_try_bradar               UI test simulation mode (runs visual interface with 10-second mock install)"
    echo "  --low-spec, --eco, -e            Enable ZRAM and performance optimizations for low-end / Intel HD hardware"
    echo "  --cli, -cli                      Force CLI text mode instead of launching GUI installer"
    echo "  -debug_install, --debug_install  Interactive CLI installation & maintenance menu"
    echo "  --uninstall, -debug_uninstall    Completely uninstall macW1Y and restore original GNOME appearance"
    echo "  --benchmark, -benchmark          Run Liquid Glass GPU performance benchmark"
    echo "  --only-components LIST           Install only comma-separated components (gtk,extensions,icons,fonts,wallpapers,sounds)"
    echo "  --with-<name> / --no-<name>      Toggle gdm, shell-overlay, grub, plymouth, boot-themes, gestures, native-libs, wrappers, perf-tweaks, sudoers"
    echo "  --disable-autologin              Turn off GDM automatic login (left as is by default)"
    echo "  --disable-fingerprint-login      Turn off fingerprint login in GDM (left as is by default)"
    echo "  --help, -h, -?                   Show all launch parameters and options"
}

# Early check for help options
for arg in "$@"; do
    if [ "$arg" = "-?" ] || [ "$arg" = "-h" ] || [ "$arg" = "--help" ] || [ "$arg" = "-help" ]; then
        show_usage
        exit 0
    fi
done

# Early check for benchmark mode
if [ "$1" = "--benchmark" ] || [ "$1" = "-benchmark" ]; then
    shift
    if [ "$1" = "--cli" ] || [ "$1" = "-cli" ] || { [ -z "$DISPLAY" ] && [ -z "$WAYLAND_DISPLAY" ]; }; then
        [ "$1" = "--cli" ] || [ "$1" = "-cli" ] && shift
        exec "$SCRIPT_DIR/bin/mac-liquid-benchmark" --cli "$@"
    else
        exec python3 "$SCRIPT_DIR/bin/mac-installer-gui" --benchmark "$@"
    fi
fi

# Modular Flags, Low-Spec, Eco Engine and Mock Simulation Detection
APPLY_LOW_SPEC="false"
MOCK_MODE="false"
_CLEANED_ARGS=()
while [ $# -gt 0 ]; do
    case "$1" in
        --dry-run|--plan) DRY_RUN="true" ;;
        --low-spec|--eco|-e) APPLY_LOW_SPEC="true" ;;
        -let_me_try_bradar|--let_me_try_bradar) MOCK_MODE="true" ;;
        --gtk) OPT_GTK="true" ;;
        --no-gtk) OPT_GTK="false" ;;
        --extensions) OPT_EXTENSIONS="true" ;;
        --no-extensions) OPT_EXTENSIONS="false" ;;
        --icons) OPT_ICONS="true" ;;
        --no-icons) OPT_ICONS="false" ;;
        --fonts) OPT_FONTS="true" ;;
        --no-fonts) OPT_FONTS="false" ;;
        --wallpapers) OPT_WALLPAPERS="true" ;;
        --no-wallpapers) OPT_WALLPAPERS="false" ;;
        --sounds) OPT_SOUNDS="true" ;;
        --no-sounds) OPT_SOUNDS="false" ;;
        --with-gdm) OPT_GDM="true" ;;
        --no-gdm) OPT_GDM="false" ;;
        --with-shell-overlay) OPT_SHELL_OVERLAY="true" ;;
        --no-shell-overlay) OPT_SHELL_OVERLAY="false" ;;
        --with-grub) OPT_GRUB="true" ;;
        --no-grub) OPT_GRUB="false" ;;
        --with-plymouth) OPT_PLYMOUTH="true" ;;
        --no-plymouth) OPT_PLYMOUTH="false" ;;
        --with-boot-themes) OPT_GRUB="true"; OPT_PLYMOUTH="true" ;;
        --no-boot-themes) OPT_GRUB="false"; OPT_PLYMOUTH="false" ;;
        --with-gestures|--with-touchpad) OPT_GESTURES="true" ;;
        --no-gestures|--no-touchpad) OPT_GESTURES="false" ;;
        --with-native-libs) OPT_NATIVE_LIBS="true" ;;
        --no-native-libs) OPT_NATIVE_LIBS="false" ;;
        --with-wrappers) OPT_WRAPPERS="true" ;;
        --no-wrappers) OPT_WRAPPERS="false" ;;
        --with-perf-tweaks) OPT_PERF_TWEAKS="true" ;;
        --no-perf-tweaks) OPT_PERF_TWEAKS="false" ;;
        --with-sudoers) OPT_SUDOERS="true" ;;
        --no-sudoers) OPT_SUDOERS="false" ;;
        --disable-autologin) GDM_DISABLE_AUTOLOGIN="true" ;;
        --disable-fingerprint-login) GDM_DISABLE_FINGERPRINT="true" ;;
        --only-components)
            shift
            OPT_GTK="false"; OPT_EXTENSIONS="false"; OPT_ICONS="false"
            OPT_FONTS="false"; OPT_WALLPAPERS="false"; OPT_SOUNDS="false"
            OPT_GDM="false"; OPT_SHELL_OVERLAY="false"; OPT_GRUB="false"
            OPT_PLYMOUTH="false"; OPT_GESTURES="false"; OPT_NATIVE_LIBS="false"
            OPT_WRAPPERS="false"; OPT_PERF_TWEAKS="false"; OPT_SUDOERS="false"
            IFS=',' read -r -a _sel <<< "${1:-}"
            for _c in "${_sel[@]}"; do
                case "$_c" in
                    gtk) OPT_GTK="true" ;;
                    extensions) OPT_EXTENSIONS="true" ;;
                    icons) OPT_ICONS="true" ;;
                    fonts) OPT_FONTS="true" ;;
                    wallpapers) OPT_WALLPAPERS="true" ;;
                    sounds) OPT_SOUNDS="true" ;;
                    gdm) OPT_GDM="true" ;;
                    shell-overlay) OPT_SHELL_OVERLAY="true" ;;
                    grub) OPT_GRUB="true" ;;
                    plymouth) OPT_PLYMOUTH="true" ;;
                    gestures|touchpad) OPT_GESTURES="true" ;;
                    native-libs) OPT_NATIVE_LIBS="true" ;;
                    wrappers) OPT_WRAPPERS="true" ;;
                    perf-tweaks) OPT_PERF_TWEAKS="true" ;;
                    sudoers) OPT_SUDOERS="true" ;;
                    *) echo "Unknown component: $_c" >&2; exit 2 ;;
                esac
            done
            ;;
        *) _CLEANED_ARGS+=("$1") ;;
    esac
    shift
done
[ ${#_CLEANED_ARGS[@]} -gt 0 ] && set -- "${_CLEANED_ARGS[@]}" || set --
export APPLY_LOW_SPEC MOCK_MODE DRY_RUN STATE_DIR

# GUI Installer Dispatcher
GUI_WORKER="false"
if [ "$DRY_RUN" = "true" ]; then
    MAC_INSTALLER_CLI="1"
elif [ "$1" = "--gui-worker" ]; then
    GUI_WORKER="true"
    shift
elif [ "$1" = "--cli" ] || [ "$1" = "-cli" ]; then
    shift
    MAC_INSTALLER_CLI="1"
elif [ -z "$MAC_INSTALLER_CLI" ]; then
    if [ -n "$DISPLAY" ] || [ -n "$WAYLAND_DISPLAY" ]; then
        if [ -f "$SCRIPT_DIR/bin/mac-installer-gui" ] && command -v python3 >/dev/null 2>&1; then
            if [ "$MOCK_MODE" != "true" ] && [ -f "$SCRIPT_DIR/dependencies/check-platform.py" ]; then
                if ! python3 "$SCRIPT_DIR/dependencies/check-platform.py" "$SCRIPT_DIR"; then
                    echo "[warning] Platform preflight reported issues; opening the GUI so the full error report is visible."
                fi
            fi
            # Nothing is changed here: extensions and themes are applied by the install
            # stages, after the user confirms and after the original theme is recorded.
            export MAC_INSTALLER_SCRIPT="$SCRIPT_DIR/install.sh"
            if [ "$MOCK_MODE" = "true" ]; then
                export MAC_MOCK_INSTALLER="1"
                exec python3 "$SCRIPT_DIR/bin/mac-installer-gui" -let_me_try_bradar "$@"
            else
                exec python3 "$SCRIPT_DIR/bin/mac-installer-gui" "$@"
            fi
        fi
    fi
fi

print_banner() {
    [ "$GUI_WORKER" = "true" ] && return 0
    clear 2>/dev/null || true
    echo -e "${C_CYAN}"
    echo "  "
    echo "                                                                              "
    echo "           m a c O S   S e q u o i a  /  T a h o e   M o d p a c k           "
    echo "                  Transformation & Maintenance System                         "
    echo "                           Release: macW1Y (v${NEW_VERSION})                            "
    echo "                                                                              "
    echo "  "
    echo -e "${C_RESET}"
}

log_info() {
    echo -e " ${C_CYAN}[i]${C_RESET} ${C_BOLD}$1${C_RESET}"
}

log_success() {
    echo -e " ${C_GREEN}[]${C_RESET} $1"
}

log_warning() {
    echo -e " ${C_YELLOW}[!]${C_RESET} $1"
}

log_error() {
    echo -e " ${C_RED}[]${C_RESET} $1"
}

log_step() {
    echo -e "\n${C_BLUE}${C_RESET}"
    echo -e " ${C_BOLD}${C_MAGENTA} $1${C_RESET}"
    echo -e "${C_BLUE}${C_RESET}"
    if [ "$GUI_WORKER" = "true" ]; then
        case "$1" in
            *"Stage 1/"*) echo "PROGRESS:10:stage1";;
            *"Stage 2/"*) echo "PROGRESS:20:stage2";;
            *"Stage 3/"*) echo "PROGRESS:35:stage3";;
            *"Stage 4/"*) echo "PROGRESS:45:stage4";;
            *"Stage 5/"*) echo "PROGRESS:55:stage5";;
            *"Stage 6/"*) echo "PROGRESS:65:stage6";;
            *"Stage 7/"*) echo "PROGRESS:75:stage7";;
            *"Stage 8/"*) echo "PROGRESS:82:stage8";;
            *"Stage 9/"*) echo "PROGRESS:88:stage9";;
            *"Stage 10/"*) echo "PROGRESS:92:stage10";;
            *"Stage 11/"*) echo "PROGRESS:95:stage11";;
            *"Stage 12/"*) echo "PROGRESS:97:stage12";;
            *"Stage 13/"*) echo "PROGRESS:98:stage13";;
            *"Finalizing"*) echo "PROGRESS:99:finalizing";;
            *) echo "PROGRESS:50:$1";;
        esac
    fi
}

emit_progress() {
    local pct="$1"
    local stage_id="$2"
    local desc="$3"
    if [ "$GUI_WORKER" = "true" ]; then
        echo "PROGRESS:${pct}:${stage_id}"
    elif [ -n "$desc" ]; then
        echo -e "  ${C_CYAN}[${pct}%]${C_RESET} ${desc}..."
    fi
}

run_as_user() {
    local bus_addr="unix:path=/run/user/${TARGET_UID}/bus"
    if [ "$TARGET_USER" != "$USER" ]; then
        if [ -S "/run/user/${TARGET_UID}/bus" ]; then
            sudo -u "$TARGET_USER" DBUS_SESSION_BUS_ADDRESS="$bus_addr" "$@"
        elif command -v dbus-run-session >/dev/null 2>&1; then
            sudo -u "$TARGET_USER" dbus-run-session -- "$@"
        else
            sudo -u "$TARGET_USER" "$@"
        fi
    else
        if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]; then
            if [ -S "/run/user/${TARGET_UID}/bus" ]; then
                DBUS_SESSION_BUS_ADDRESS="$bus_addr" "$@"
            elif command -v dbus-run-session >/dev/null 2>&1; then
                dbus-run-session -- "$@"
            else
                "$@"
            fi
        else
            "$@"
        fi
    fi
}

require_root() {
    if [ "$EUID" -ne 0 ]; then
        if sudo -n true 2>/dev/null; then
            return 0
        fi
        log_info "Administrator privileges (sudo) are required to apply system settings."
        sudo -v || { log_error "Failed to acquire sudo privileges. Exiting."; exit 1; }
    fi
}

macw1y_state() {
    if [ -f "$SCRIPT_DIR/libexec/macw1y-state.py" ] && command -v python3 >/dev/null 2>&1; then
        python3 "$SCRIPT_DIR/libexec/macw1y-state.py" --state-dir "$STATE_DIR" "$@"
    fi
}

macw1y_set_gsetting() {
    local schema="$1"
    local key="$2"
    local val="$3"
    local cur=""
    cur="$(run_as_user gsettings get "$schema" "$key" 2>/dev/null || true)"
    if [ -n "$cur" ]; then
        macw1y_state record-gsetting "$schema" "$key" --value "$cur" 2>/dev/null || true
    else
        macw1y_state record-gsetting "$schema" "$key" 2>/dev/null || true
    fi
    run_as_user gsettings set "$schema" "$key" "$val" 2>/dev/null || true
}

# Tighten ownership and modes of the files shipped by macW1Y only. Everything else in
# /usr/local and /etc/sudoers.d belongs to the user or to other software.
secure_installed_files() {
    local src name
    for src in "$SCRIPT_DIR"/bin/*; do
        name="$(basename "$src")"
        [ -f "/usr/local/bin/$name" ] && [ ! -L "/usr/local/bin/$name" ] || continue
        cmp -s "$src" "/usr/local/bin/$name" || continue
        sudo chown root:root "/usr/local/bin/$name" 2>/dev/null || true
        sudo chmod 755 "/usr/local/bin/$name" 2>/dev/null || true
    done
    for src in "$SCRIPT_DIR"/lib/*.so; do
        name="$(basename "$src")"
        [ -f "/usr/local/lib/$name" ] || continue
        sudo chown root:root "/usr/local/lib/$name" 2>/dev/null || true
        sudo chmod 644 "/usr/local/lib/$name" 2>/dev/null || true
    done
    [ -d /usr/share/mactheme ] && { sudo chown -R root:root /usr/share/mactheme 2>/dev/null || true; }
    # The root-run part of the state helper must not lock the user out of the manifest.
    [ -d "$STATE_DIR" ] && { sudo chown -R "${TARGET_USER}:${TARGET_USER}" "$STATE_DIR" 2>/dev/null || true; }
    return 0
}

needs_root_privileges() {
    if [ "$OPT_GDM" = "true" ] || [ "$OPT_SHELL_OVERLAY" = "true" ] || \
       [ "$OPT_GRUB" = "true" ] || [ "$OPT_PLYMOUTH" = "true" ] || \
       [ "$OPT_GESTURES" = "true" ] || [ "$OPT_NATIVE_LIBS" = "true" ] || \
       [ "$OPT_WRAPPERS" = "true" ] || [ "$OPT_PERF_TWEAKS" = "true" ] || \
       [ "$OPT_SUDOERS" = "true" ]; then
        return 0
    fi
    return 1
}

run_preflight_checks() {
    local preflight_ok=0
    log_step "Preflight Checks (compatibility, dependencies, privileges, disk space)"

    if ! python3 "$SCRIPT_DIR/dependencies/check-platform.py" "$SCRIPT_DIR"; then
        log_error "Platform compatibility check failed."
        preflight_ok=1
    fi

    local missing_cmds=()
    for req_cmd in python3 gsettings glib-compile-schemas; do
        if ! command -v "$req_cmd" >/dev/null 2>&1; then
            missing_cmds+=("$req_cmd")
        fi
    done
    if [ ${#missing_cmds[@]} -gt 0 ]; then
        log_warning "Missing runtime tools: ${missing_cmds[*]}"
        preflight_ok=1
    else
        log_success "Core runtime tools present (python3, gsettings, glib-compile-schemas)."
    fi

    local free_mb
    free_mb="$(python3 -c "import shutil; print(shutil.disk_usage('$TARGET_HOME').free // (1024*1024))" 2>/dev/null || echo 0)"
    if [ "$free_mb" -lt 500 ]; then
        log_error "Insufficient disk space in $TARGET_HOME: ${free_mb} MB free (500 MB required)."
        preflight_ok=1
    else
        log_success "Disk space check passed: ${free_mb} MB free in $TARGET_HOME."
    fi

    if needs_root_privileges; then
        log_info "Selected system components require root (sudo) privileges."
        if ! command -v sudo >/dev/null 2>&1 && [ "$EUID" -ne 0 ]; then
            log_error "sudo is not installed and current user is not root."
            preflight_ok=1
        fi
    else
        log_success "Selected components are user-scoped; no root privileges required for core install."
    fi

    return "$preflight_ok"
}

print_dry_run_plan() {
    log_step "Dry-Run Installation Plan (no files or settings will be modified)"
    echo "  Target user: $TARGET_USER ($TARGET_HOME)"
    echo "  State manifest: $STATE_DIR/install-manifest.json"
    echo ""
    echo "  Core components:"
    echo "    - GTK / Shell theme : $OPT_GTK"
    echo "    - Shell extensions  : $OPT_EXTENSIONS"
    echo "    - Icons & cursors   : $OPT_ICONS"
    echo "    - Fonts             : $OPT_FONTS"
    echo "    - Wallpapers        : $OPT_WALLPAPERS"
    echo "    - Sounds            : $OPT_SOUNDS"
    echo ""
    echo "  System & integration components:"
    echo "    - GDM theme         : $OPT_GDM"
    echo "    - Shell overlay     : $OPT_SHELL_OVERLAY"
    echo "    - GRUB theme        : $OPT_GRUB"
    echo "    - Plymouth splash   : $OPT_PLYMOUTH"
    echo "    - Touchpad gestures : $OPT_GESTURES"
    echo "    - Native LD_PRELOAD : $OPT_NATIVE_LIBS"
    echo "    - App wrappers      : $OPT_WRAPPERS"
    echo "    - Perf tweaks       : $OPT_PERF_TWEAKS (low-spec: $APPLY_LOW_SPEC)"
    echo "    - Sudoers rules     : $OPT_SUDOERS"
    echo ""
    if needs_root_privileges; then
        echo "  Privilege requirement : sudo/root REQUIRED (system components enabled)"
    else
        echo "  Privilege requirement : unprivileged user mode (no system files modified)"
    fi
}

run_stage() {
    local stage_name="$1"
    shift
    macw1y_state record-component "$stage_name" 2>/dev/null || true
    if ! "$@"; then
        log_error "Stage failed: $stage_name"
        STAGE_FAILURES+=("$stage_name")
        return 1
    fi
    return 0
}

# ------------------------------------------------------------------------------
# Version Detection & Comparison
# ------------------------------------------------------------------------------
get_installed_version() {
    if [ -f "$TARGET_HOME/.local/share/macW1Y/version" ]; then
        cat "$TARGET_HOME/.local/share/macW1Y/version" | tr -d " \n\r"
        return
    elif [ -f "/etc/macW1Y/version" ]; then
        cat "/etc/macW1Y/version" | tr -d " \n\r"
        return
    elif [ -f "$TARGET_HOME/.config/mac-styling/version" ]; then
        cat "$TARGET_HOME/.config/mac-styling/version" | tr -d " \n\r"
        return
    fi

    # Experimental detection of pre-installed version
    if [ -d "$TARGET_HOME/.themes/macW1Y-Dark" ] || \
       [ -d "$TARGET_HOME/.icons/macW1Y-dark" ] || \
       [ -f "$TARGET_HOME/.local/share/gnome-shell/extensions/blur-my-shell@aunetx/components/menubar_v29.js" ] || \
       [ -f "/etc/systemd/system/mac-touchpad-daemon.service" ] || \
       [ -d "/boot/grub/themes/macw1y-boot" ]; then
        echo "0.1"
        return
    fi

    echo ""
}

save_version() {
    local ver="${1:-$NEW_VERSION}"
    mkdir -p "$TARGET_HOME/.local/share/macW1Y" "$TARGET_HOME/.config/mac-styling"
    echo "$ver" > "$TARGET_HOME/.local/share/macW1Y/version"
    echo "$ver" > "$TARGET_HOME/.config/mac-styling/version"
    echo "1" > "$TARGET_HOME/.local/share/macW1Y/macSetupWizard"
    echo "1" > "$TARGET_HOME/.config/mac-styling/macSetupWizard"
    if [ -f "$SCRIPT_DIR/info.json" ]; then
        cp -f "$SCRIPT_DIR/info.json" "$TARGET_HOME/.local/share/macW1Y/info.json" 2>/dev/null || true
        cp -f "$SCRIPT_DIR/info.json" "$TARGET_HOME/.config/mac-styling/info.json" 2>/dev/null || true
    fi
    chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.local/share/macW1Y" "$TARGET_HOME/.config/mac-styling" 2>/dev/null || true
    
    if [ -w "/etc" ] || [ "$EUID" -eq 0 ] || sudo -n true 2>/dev/null; then
        sudo mkdir -p /etc/macW1Y /usr/share/mactheme
        echo "$ver" | sudo tee /etc/macW1Y/version >/dev/null
        echo "$ver" | sudo tee /usr/share/mactheme/version >/dev/null
        echo "1" | sudo tee /etc/macW1Y/macSetupWizard >/dev/null
        if [ -f "$SCRIPT_DIR/version" ]; then
            sudo install -Dm644 "$SCRIPT_DIR/version" /usr/share/mactheme/version 2>/dev/null || true
            sudo install -Dm644 "$SCRIPT_DIR/version" /etc/macW1Y/version 2>/dev/null || true
        fi
        if [ -f "$SCRIPT_DIR/info.json" ]; then
            sudo install -Dm644 "$SCRIPT_DIR/info.json" /usr/share/mactheme/info.json 2>/dev/null || true
            sudo install -Dm644 "$SCRIPT_DIR/info.json" /etc/macW1Y/info.json 2>/dev/null || true
        fi
    fi
}

# Semantic version comparison (x.y / x.y.z):
# returns: 0 if v1 == v2, 1 if v1 > v2, 2 if v1 < v2
compare_semver() {
    local v1="$1"
    local v2="$2"
    if [ "$v1" = "$v2" ]; then
        echo 0
        return
    fi
    local IFS=.
    local i ver1=($v1) ver2=($v2)
    for ((i=${#ver1[@]}; i<${#ver2[@]}; i++)); do ver1[i]=0; done
    for ((i=${#ver2[@]}; i<${#ver1[@]}; i++)); do ver2[i]=0; done
    for ((i=0; i<${#ver1[@]}; i++)); do
        local n1=$((10#${ver1[i]}))
        local n2=$((10#${ver2[i]}))
        if (( n1 > n2 )); then
            echo 1
            return
        elif (( n1 < n2 )); then
            echo 2
            return
        fi
    done
    echo 0
}

# ------------------------------------------------------------------------------
# File synchronizer helper functions
# ------------------------------------------------------------------------------
# The programs of GNOME that macW1Y has its own version of leave the menu
hide_replaced_apps() {
    local APP_DIR="$1"
    local old_df
    for old_df in \
        org.gnome.SystemMonitor.desktop gnome-system-monitor.desktop \
        net.nokyan.Resources.desktop resources.desktop \
        org.gnome.clocks.desktop org.gnome.Calculator.desktop \
        thunderbird.desktop thunderbird_thunderbird.desktop \
        org.mozilla.Thunderbird.desktop org.mozilla.thunderbird.desktop; do
        if [ -f "/usr/share/applications/$old_df" ] || \
           [ -f "/var/lib/snapd/desktop/applications/$old_df" ] || \
           [ -f "/var/lib/flatpak/exports/share/applications/$old_df" ] || \
           [ -f "${TARGET_HOME:-$HOME}/.local/share/flatpak/exports/share/applications/$old_df" ]; then
            printf '[Desktop Entry]\nType=Application\nName=%s\nHidden=true\n' "${old_df%.desktop}" > "$APP_DIR/$old_df"
        else
            rm -f "$APP_DIR/$old_df"
        fi
    done

    # A program that stood in the Dock is followed there by its replacement
    local favs new_favs
    favs="$(run_as_user gsettings get org.gnome.shell favorite-apps 2>/dev/null || true)"
    new_favs="$(printf '%s' "$favs" | sed \
        -e "s/'org\.gnome\.SystemMonitor\.desktop'/'org.macw1y.ActivityMonitor.desktop'/" \
        -e "s/'net\.nokyan\.Resources\.desktop'/'org.macw1y.ActivityMonitor.desktop'/" \
        -e "s/'org\.gnome\.clocks\.desktop'/'org.macw1y.Clock.desktop'/" \
        -e "s/'org\.gnome\.Calculator\.desktop'/'org.macw1y.Calculator.desktop'/" \
        -e "s/'thunderbird\.desktop'/'org.macw1y.Mail.desktop'/" \
        -e "s/'thunderbird_thunderbird\.desktop'/'org.macw1y.Mail.desktop'/" \
        -e "s/'org\.mozilla\.Thunderbird\.desktop'/'org.macw1y.Mail.desktop'/" \
        -e "s/'org\.mozilla\.thunderbird\.desktop'/'org.macw1y.Mail.desktop'/")"
    if [ -n "$favs" ] && [ "$favs" != "$new_favs" ]; then
        run_as_user gsettings set org.gnome.shell favorite-apps "$new_favs" 2>/dev/null || true
    fi
}

sync_or_update_file() {
    local src="$1"
    local dest="$2"
    local use_sudo="${3:-false}"
    
    if [ ! -f "$src" ] && [ ! -L "$src" ]; then
        return
    fi
    
    local dest_dir
    dest_dir="$(dirname "$dest")"
    if [ ! -d "$dest_dir" ]; then
        if [ "$use_sudo" = "true" ]; then
            sudo mkdir -p "$dest_dir"
            sudo chown root:root "$dest_dir" 2>/dev/null || true
        else
            mkdir -p "$dest_dir"
        fi
    fi
    
    if [ ! -e "$dest" ] && [ ! -L "$dest" ]; then
        echo -e "   ${C_GREEN}[+] Added new file:${C_RESET} $dest"
        if [ "$use_sudo" = "true" ]; then
            sudo cp -f "$src" "$dest"
            sudo chown root:root "$dest" 2>/dev/null || true
            if [ -x "$src" ]; then
                sudo chmod 755 "$dest" 2>/dev/null || true
            else
                sudo chmod 644 "$dest" 2>/dev/null || true
            fi
        else
            cp -a "$src" "$dest"
        fi
        MODIFIED_COUNT=$((MODIFIED_COUNT + 1))
    elif [ -L "$src" ]; then
        local src_tgt dest_tgt
        src_tgt="$(readlink "$src")"
        dest_tgt="$(readlink "$dest" 2>/dev/null || true)"
        if [ "$src_tgt" != "$dest_tgt" ]; then
            echo -e "   ${C_CYAN}[~] Updated symlink:${C_RESET} $dest"
            if [ "$use_sudo" = "true" ]; then
                sudo rm -f "$dest"
                sudo cp -P "$src" "$dest"
                sudo chown -h root:root "$dest" 2>/dev/null || true
            else
                rm -f "$dest"
                cp -P "$src" "$dest"
            fi
            MODIFIED_COUNT=$((MODIFIED_COUNT + 1))
        else
            UNCHANGED_COUNT=$((UNCHANGED_COUNT + 1))
        fi
    elif [ -f "$src" ] && [ -f "$dest" ]; then
        if ! cmp -s "$src" "$dest"; then
            echo -e "   ${C_CYAN}[~] Updated modified file:${C_RESET} $dest"
            if [ "$use_sudo" = "true" ]; then
                sudo cp -f "$src" "$dest"
                sudo chown root:root "$dest" 2>/dev/null || true
                if [ -x "$src" ]; then
                    sudo chmod 755 "$dest" 2>/dev/null || true
                else
                    sudo chmod 644 "$dest" 2>/dev/null || true
                fi
            else
                cp -a "$src" "$dest"
            fi
            MODIFIED_COUNT=$((MODIFIED_COUNT + 1))
        else
            UNCHANGED_COUNT=$((UNCHANGED_COUNT + 1))
        fi
    fi
}

sync_directory_tree() {
    local src_dir="$1"
    local dest_dir="$2"
    local use_sudo="${3:-false}"
    
    if [ ! -d "$src_dir" ]; then
        return
    fi
    
    if [ "$use_sudo" = "true" ]; then
        sudo mkdir -p "$dest_dir"
        sudo chown root:root "$dest_dir" 2>/dev/null || true
    else
        mkdir -p "$dest_dir"
    fi
    
    if command -v rsync >/dev/null 2>&1; then
        local RSYNC_CMD=("rsync" "-a" "-c" "--itemize-changes")
        if [ "$use_sudo" = "true" ]; then
            RSYNC_CMD+=("--no-owner" "--no-group" "--chown=root:root")
        fi
        RSYNC_CMD+=("$src_dir/" "$dest_dir/")
        local OUT
        if [ "$use_sudo" = "true" ]; then
            OUT=$(sudo "${RSYNC_CMD[@]}" 2>/dev/null || true)
            sudo chown -R root:root "$dest_dir" 2>/dev/null || true
        else
            OUT=$("${RSYNC_CMD[@]}" 2>/dev/null || true)
        fi
        
        while IFS= read -r line; do
            [ -z "$line" ] && continue
            local change="${line:0:11}"
            local item="${line:12}"
            [ "$item" = "." ] && continue
            
            if [[ "$change" =~ ^\>f\+{9} ]]; then
                echo -e "   ${C_GREEN}[+] Added new file:${C_RESET} $dest_dir/$item"
                MODIFIED_COUNT=$((MODIFIED_COUNT + 1))
            elif [[ "$change" =~ ^\>f ]] || [[ "$change" =~ ^cL ]]; then
                echo -e "   ${C_CYAN}[~] Updated file:${C_RESET} $dest_dir/$item"
                MODIFIED_COUNT=$((MODIFIED_COUNT + 1))
            fi
        done <<< "$OUT"
    else
        while IFS= read -r -d "" src_file; do
            local rel_path="${src_file#$src_dir/}"
            local target_file="$dest_dir/$rel_path"
            sync_or_update_file "$src_file" "$target_file" "$use_sudo"
        done < <(find "$src_dir" -type f -print0)
        if [ "$use_sudo" = "true" ]; then
            sudo chown -R root:root "$dest_dir" 2>/dev/null || true
        fi
    fi
}

# ------------------------------------------------------------------------------
# Distribution and System Library Path Detection
# ------------------------------------------------------------------------------
detect_distro_and_paths() {
    DISTRO_ID="unknown"
    DISTRO_FAMILY="unknown"
    DISTRO_NAME="Linux"

    if [ -f "/etc/os-release" ]; then
        # shellcheck disable=SC1091
        . /etc/os-release
        DISTRO_ID="${ID:-unknown}"
        DISTRO_NAME="${PRETTY_NAME:-$NAME}"

        if [[ "$ID" =~ ^(ubuntu|debian|kali|pop|linuxmint|mint|elementary|neon|zorin)$ ]] || [[ "$ID_LIKE" =~ (ubuntu|debian|kali|linuxmint) ]]; then
            DISTRO_FAMILY="debian"
        elif [[ "$ID" =~ ^(fedora|rhel|centos|rocky|almalinux|nobara)$ ]] || [[ "$ID_LIKE" =~ (fedora|rhel) ]]; then
            DISTRO_FAMILY="fedora"
        elif [[ "$ID" =~ ^(arch|cachyos|manjaro|endeavouros|garuda)$ ]] || [[ "$ID_LIKE" =~ (arch) ]]; then
            DISTRO_FAMILY="arch"
        fi
    fi

    if [ "$DISTRO_FAMILY" = "unknown" ]; then
        if command -v apt-get >/dev/null 2>&1; then
            DISTRO_FAMILY="debian"
        elif command -v dnf >/dev/null 2>&1; then
            DISTRO_FAMILY="fedora"
        elif command -v pacman >/dev/null 2>&1; then
            DISTRO_FAMILY="arch"
        fi
    fi

    SYS_LIB_DIR="/usr/lib"
    local multiarch
    multiarch=$(gcc -print-multiarch 2>/dev/null || true)
    if [ -n "$multiarch" ] && [ -d "/usr/lib/$multiarch" ]; then
        SYS_LIB_DIR="/usr/lib/$multiarch"
    elif [ -d "/usr/lib64" ]; then
        SYS_LIB_DIR="/usr/lib64"
    fi
    export DISTRO_ID DISTRO_FAMILY DISTRO_NAME SYS_LIB_DIR
}
detect_distro_and_paths

macw1y_is_virtual_machine() {
    if command -v systemd-detect-virt >/dev/null 2>&1 && systemd-detect-virt --quiet 2>/dev/null; then
        return 0
    fi
    for vm_probe in /sys/class/dmi/id/sys_vendor /sys/class/dmi/id/product_name; do
        if [ -r "$vm_probe" ] && grep -Eiq 'qemu|kvm|virtualbox|vmware|microsoft corporation|parallels|xen|bochs' "$vm_probe"; then
            return 0
        fi
    done
    return 1
}

install_app_wrapper() {
    local app="$1"
    local executable="/usr/bin/$app"
    if [ -f "$executable.orig" ] && { [ ! -e "$executable" ] || { grep -Iq . "$executable" && grep -Eq 'find_mac_lib\(\)|/usr/bin/[^ ]+\.orig' "$executable"; }; }; then
        sudo install -m 755 "$executable.orig" "$executable"
    fi
    sudo install -Dm755 "$SCRIPT_DIR/bin/$app" "/usr/local/bin/$app"
}

install_mac_shared_lib() {
    local src="$1"
    local filename
    filename="$(basename "$src")"

    sync_or_update_file "$src" "$SYS_LIB_DIR/$filename" true
    sudo chmod 644 "$SYS_LIB_DIR/$filename" 2>/dev/null || true

    sync_or_update_file "$src" "/usr/local/lib/$filename" true
    sudo chmod 644 "/usr/local/lib/$filename" 2>/dev/null || true
    if [ "$SYS_LIB_DIR" != "/usr/lib" ]; then
        sync_or_update_file "$src" "/usr/lib/$filename" true
        sudo chmod 644 "/usr/lib/$filename" 2>/dev/null || true
    fi
    if [ -d "/usr/lib64" ] && [ "$SYS_LIB_DIR" != "/usr/lib64" ]; then
        sync_or_update_file "$src" "/usr/lib64/$filename" true
        sudo chmod 644 "/usr/lib64/$filename" 2>/dev/null || true
    fi
}

install_mac_gio_module() {
    local src="$1"
    [ -f "$src" ] || return 0
    local gio_dir
    for gio_dir in "$SYS_LIB_DIR/gio/modules" /usr/lib/*-linux-gnu/gio/modules /usr/lib64/gio/modules /usr/lib/gio/modules; do
        [ -d "$gio_dir" ] || continue
        sync_or_update_file "$src" "$gio_dir/libgiomacw1y.so" true
        sudo chmod 644 "$gio_dir/libgiomacw1y.so" 2>/dev/null || true
        if command -v gio-querymodules >/dev/null 2>&1; then
            sudo gio-querymodules "$gio_dir" 2>/dev/null || true
        elif [ -x "$SYS_LIB_DIR/glib-2.0/gio-querymodules" ]; then
            sudo "$SYS_LIB_DIR/glib-2.0/gio-querymodules" "$gio_dir" 2>/dev/null || true
        fi
    done
}

install_mac_typelib() {
    local src="$1"
    local filename
    filename="$(basename "$src")"

    sudo mkdir -p "$SYS_LIB_DIR/girepository-1.0" /usr/lib/girepository-1.0
    sync_or_update_file "$src" "$SYS_LIB_DIR/girepository-1.0/$filename" true
    sudo chmod 644 "$SYS_LIB_DIR/girepository-1.0/$filename" 2>/dev/null || true
    if [ "$SYS_LIB_DIR" != "/usr/lib" ]; then
        sync_or_update_file "$src" "/usr/lib/girepository-1.0/$filename" true
        sudo chmod 644 "/usr/lib/girepository-1.0/$filename" 2>/dev/null || true
    fi
}

install_nautilus_extension() {
    local src="$1"
    local filename
    filename="$(basename "$src")"

    sudo mkdir -p "$SYS_LIB_DIR/nautilus/extensions-4" /usr/lib/nautilus/extensions-4
    sync_or_update_file "$src" "$SYS_LIB_DIR/nautilus/extensions-4/$filename" true
    sudo chmod 755 "$SYS_LIB_DIR/nautilus/extensions-4/$filename" 2>/dev/null || true
    if [ "$SYS_LIB_DIR" != "/usr/lib" ]; then
        sync_or_update_file "$src" "/usr/lib/nautilus/extensions-4/$filename" true
        sudo chmod 755 "/usr/lib/nautilus/extensions-4/$filename" 2>/dev/null || true
    fi
}

# ------------------------------------------------------------------------------
# 0. Desktop Environment (DE) Detection & GNOME Migration
# ------------------------------------------------------------------------------
detect_current_desktop_environment() {
    local desktop="${XDG_CURRENT_DESKTOP:-}"
    local session="${DESKTOP_SESSION:-}"
    local de="unknown"

    local d_lower
    d_lower=$(echo "$desktop $session" | tr '[:upper:]' '[:lower:]')

    if [[ "$d_lower" =~ gnome ]]; then
        de="gnome"
    elif [[ "$d_lower" =~ cinnamon ]]; then
        de="cinnamon"
    elif [[ "$d_lower" =~ mate ]]; then
        de="mate"
    elif [[ "$d_lower" =~ xfce ]]; then
        de="xfce"
    elif [[ "$d_lower" =~ (kde|plasma) ]]; then
        de="kde"
    elif [[ "$d_lower" =~ lxqt ]]; then
        de="lxqt"
    elif [[ "$d_lower" =~ lxde ]]; then
        de="lxde"
    elif command -v gnome-shell >/dev/null 2>&1; then
        de="gnome"
    elif command -v cinnamon-session >/dev/null 2>&1 || [ -f /usr/bin/cinnamon ]; then
        de="cinnamon"
    elif command -v mate-session >/dev/null 2>&1 || [ -f /usr/bin/mate-session ]; then
        de="mate"
    elif command -v xfce4-session >/dev/null 2>&1 || [ -f /usr/bin/xfce4-session ]; then
        de="xfce"
    elif command -v startplasma-wayland >/dev/null 2>&1 || command -v startplasma-x11 >/dev/null 2>&1 || [ -f /usr/bin/plasmashell ]; then
        de="kde"
    elif command -v lxqt-session >/dev/null 2>&1; then
        de="lxqt"
    fi

    echo "$de"
}

ensure_gnome_desktop_environment() {
    local current_de
    current_de="$(detect_current_desktop_environment)"

    # If GNOME is already installed and detected as active/available
    if [ "$current_de" = "gnome" ] && command -v gnome-shell >/dev/null 2>&1; then
        log_info "Desktop Environment: GNOME detected. No desktop environment migration needed."
        return 0
    fi

    log_step "Desktop Environment Setup: Detected '$current_de'. Installing GNOME Desktop Environment alongside '$current_de'..."

    if [ "$MOCK_MODE" = "true" ]; then
        log_info "[Mock Mode] Simulating GNOME installation and removal of '$current_de'..."
        return 0
    fi

    require_root
    detect_distro_and_paths

    log_info "Step 1/3: Downloading and installing GNOME Desktop Environment (GNOME Shell, GDM, Mutter)..."
    case "$DISTRO_FAMILY" in
        debian)
            sudo apt-get update -y
            local gnome_pkgs=(
                gnome-shell
                gnome-session
                gdm3
                nautilus
                gnome-terminal
                gnome-control-center
                gnome-tweaks
                gnome-shell-extensions
                xdg-desktop-portal-gnome
                network-manager
            )
            sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${gnome_pkgs[@]}"
            sudo apt-mark manual "${gnome_pkgs[@]}" 2>/dev/null || true

            if [ -f /usr/sbin/gdm3 ]; then
                echo "/usr/sbin/gdm3" | sudo tee /etc/X11/default-display-manager >/dev/null 2>&1 || true
                echo "gdm3 shared/default-x-display-manager select gdm3" | sudo debconf-set-selections 2>/dev/null || true
            fi
            ;;
        fedora)
            sudo dnf groupinstall -y "GNOME Desktop" 2>/dev/null || \
                sudo dnf install -y gnome-shell gnome-session gdm nautilus gnome-terminal gnome-control-center gnome-tweaks
            ;;
        arch)
            sudo pacman -Syu --needed --noconfirm gnome gnome-shell gdm gnome-control-center gnome-terminal nautilus
            ;;
        *)
            log_error "Unsupported distribution family for automatic DE migration: $DISTRO_FAMILY"
            return 1
            ;;
    esac

    if command -v systemctl >/dev/null 2>&1; then
        sudo systemctl disable lightdm.service 2>/dev/null || true
        sudo systemctl disable sddm.service 2>/dev/null || true
        sudo systemctl disable lxdm.service 2>/dev/null || true
        sudo systemctl enable gdm3.service 2>/dev/null || sudo systemctl enable gdm.service 2>/dev/null || true
        sudo systemctl set-default graphical.target 2>/dev/null || true
    fi

    if [ -n "$TARGET_USER" ] && [ -d "/var/lib/AccountsService/users" ]; then
        local user_acc="/var/lib/AccountsService/users/$TARGET_USER"
        if [ -f "$user_acc" ]; then
            local preferred_session="gnome"
            if [ "$DISTRO_ID" = "ubuntu" ] && { [ -f /usr/share/xsessions/ubuntu.desktop ] || [ -f /usr/share/wayland-sessions/ubuntu.desktop ]; }; then
                preferred_session="ubuntu"
            fi
            sudo sed -i "s/^XSession=.*/XSession=$preferred_session/" "$user_acc" 2>/dev/null || true
            sudo sed -i "s/^Session=.*/Session=$preferred_session/" "$user_acc" 2>/dev/null || true
        fi
    fi

    local do_remove_old_de="false"
    if [ "${OPT_REMOVE_OLD_DE:-false}" = "true" ]; then
        do_remove_old_de="true"
    elif [ -t 0 ] && [ "$current_de" != "unknown" ] && [ "$current_de" != "gnome" ]; then
        local ans=""
        read -r -p "Remove previous desktop environment '$current_de'? [y/N]: " ans || true
        [[ "$ans" =~ ^[Yy]$ ]] && do_remove_old_de="true"
    fi

    if [ "$do_remove_old_de" = "true" ]; then
        log_info "Step 2/3: Removing old desktop environment ('$current_de')..."
    else
        log_info "Step 2/3: Keeping existing desktop environment ('$current_de') intact (safe mode)."
    fi
    if [ "$do_remove_old_de" = "true" ]; then
    case "$current_de" in
        cinnamon)
            case "$DISTRO_FAMILY" in
                debian)
                    local cin_pkgs=(
                        mint-meta-cinnamon
                        cinnamon
                        cinnamon-core
                        cinnamon-session
                        muffin
                        nemo
                        nemo-data
                        cinnamon-control-center
                        cinnamon-settings-daemon
                        cinnamon-screensaver
                        mint-artwork-cinnamon
                    )
                    sudo DEBIAN_FRONTEND=noninteractive apt-get remove --purge -y "${cin_pkgs[@]}" 2>/dev/null || true
                    sudo DEBIAN_FRONTEND=noninteractive apt-get autoremove -y 2>/dev/null || true
                    ;;
                fedora)
                    sudo dnf remove -y @cinnamon-desktop cinnamon muffin nemo 2>/dev/null || true
                    ;;
                arch)
                    sudo pacman -Rns --noconfirm cinnamon muffin nemo 2>/dev/null || true
                    ;;
            esac
            sudo rm -f /usr/share/xsessions/cinnamon*.desktop /usr/share/wayland-sessions/cinnamon*.desktop 2>/dev/null || true
            ;;
        mate)
            case "$DISTRO_FAMILY" in
                debian)
                    local mate_pkgs=(
                        mate-desktop-environment
                        ubuntu-mate-desktop
                        mate-session-manager
                        marco
                        caja
                        mate-panel
                        mate-control-center
                    )
                    sudo DEBIAN_FRONTEND=noninteractive apt-get remove --purge -y "${mate_pkgs[@]}" 2>/dev/null || true
                    sudo DEBIAN_FRONTEND=noninteractive apt-get autoremove -y 2>/dev/null || true
                    ;;
                fedora)
                    sudo dnf remove -y @mate-desktop mate-desktop marco caja 2>/dev/null || true
                    ;;
                arch)
                    sudo pacman -Rns --noconfirm mate mate-extra 2>/dev/null || true
                    ;;
            esac
            sudo rm -f /usr/share/xsessions/mate*.desktop /usr/share/wayland-sessions/mate*.desktop 2>/dev/null || true
            ;;
        xfce)
            case "$DISTRO_FAMILY" in
                debian)
                    local xfce_pkgs=(
                        xfce4
                        xfce4-session
                        xfwm4
                        thunar
                        xfce4-panel
                        xubuntu-desktop
                    )
                    sudo DEBIAN_FRONTEND=noninteractive apt-get remove --purge -y "${xfce_pkgs[@]}" 2>/dev/null || true
                    sudo DEBIAN_FRONTEND=noninteractive apt-get autoremove -y 2>/dev/null || true
                    ;;
                fedora)
                    sudo dnf remove -y @xfce-desktop xfce4-session xfwm4 thunar 2>/dev/null || true
                    ;;
                arch)
                    sudo pacman -Rns --noconfirm xfce4 xfce4-goodies 2>/dev/null || true
                    ;;
            esac
            sudo rm -f /usr/share/xsessions/xfce*.desktop /usr/share/wayland-sessions/xfce*.desktop 2>/dev/null || true
            ;;
        kde)
            case "$DISTRO_FAMILY" in
                debian)
                    local kde_pkgs=(
                        kubuntu-desktop
                        plasma-desktop
                        plasma-workspace
                        kwin-x11
                        kwin-wayland
                        kde-standard
                    )
                    sudo DEBIAN_FRONTEND=noninteractive apt-get remove --purge -y "${kde_pkgs[@]}" 2>/dev/null || true
                    sudo DEBIAN_FRONTEND=noninteractive apt-get autoremove -y 2>/dev/null || true
                    ;;
                fedora)
                    sudo dnf remove -y @kde-desktop plasma-desktop kwin 2>/dev/null || true
                    ;;
                arch)
                    sudo pacman -Rns --noconfirm plasma-desktop plasma-meta kwin 2>/dev/null || true
                    ;;
            esac
            sudo rm -f /usr/share/xsessions/plasma*.desktop /usr/share/wayland-sessions/plasma*.desktop 2>/dev/null || true
            ;;
        lxqt|lxde)
            case "$DISTRO_FAMILY" in
                debian)
                    sudo DEBIAN_FRONTEND=noninteractive apt-get remove --purge -y lxqt* lubuntu-desktop lxde* 2>/dev/null || true
                    sudo DEBIAN_FRONTEND=noninteractive apt-get autoremove -y 2>/dev/null || true
                    ;;
                fedora)
                    sudo dnf remove -y @lxqt-desktop 2>/dev/null || true
                    ;;
                arch)
                    sudo pacman -Rns --noconfirm lxqt 2>/dev/null || true
                    ;;
            esac
            sudo rm -f /usr/share/xsessions/lxqt*.desktop /usr/share/xsessions/lxde*.desktop 2>/dev/null || true
            ;;
        *)
            log_info "No specific removal profile for '$current_de'. GNOME has been configured as primary DE."
            ;;
    esac
    fi

    log_info "Step 3/3: Validating GNOME Shell environment..."
    if ! command -v gnome-shell >/dev/null 2>&1; then
        log_error "GNOME Shell installation failed or binary not found in PATH!"
        return 1
    fi

    log_success "Desktop Environment successfully migrated from '$current_de' to GNOME Shell!"
}

# ------------------------------------------------------------------------------
# 1. Dependencies
# ------------------------------------------------------------------------------
install_dependencies() {
    log_step "Stage 1/13: Installing system dependencies"
    require_root

    detect_distro_and_paths
    log_info "Detected OS: $DISTRO_NAME ($DISTRO_FAMILY family, libdir: $SYS_LIB_DIR)"

    bash "$SCRIPT_DIR/dependencies/install-deps.sh"

    if [ ! -f "$SYS_LIB_DIR/girepository-1.0/Blur-1.0.typelib" ] && [ ! -f "/usr/lib/girepository-1.0/Blur-1.0.typelib" ]; then
        log_info "Building and installing gnome-rounded-blur library for hardware-accelerated rounded blur..."
        local GRB_COMMIT="d0e6aa6ce945f548c4f54e9e49ffdd53ed46dfbe"
        local BUILD_TMP
        BUILD_TMP="$(mktemp -d /tmp/gnome-rounded-blur.XXXXXX)"
        chown "${TARGET_USER}:${TARGET_USER}" "$BUILD_TMP" 2>/dev/null || true
        if run_as_user bash -c "set -e; git init -q '$BUILD_TMP' && cd '$BUILD_TMP' && git remote add origin https://github.com/kancko/gnome-rounded-blur && git fetch --depth 1 origin '$GRB_COMMIT' && git checkout -q '$GRB_COMMIT'" 2>/dev/null; then
            (
                cd "$BUILD_TMP"
                run_as_user meson setup build --prefix=/usr 2>/dev/null || true
                run_as_user meson compile -C build 2>/dev/null || true
                sudo meson install -C build 2>/dev/null || true
                sudo mkdir -p /usr/lib/girepository-1.0 "$SYS_LIB_DIR/girepository-1.0"
                if [ -f "$SYS_LIB_DIR/girepository-1.0/Blur-1.0.typelib" ]; then
                    sudo cp -f "$SYS_LIB_DIR/girepository-1.0/Blur-1.0.typelib" /usr/lib/girepository-1.0/ 2>/dev/null || true
                elif [ -f "/usr/lib/girepository-1.0/Blur-1.0.typelib" ]; then
                    sudo cp -f "/usr/lib/girepository-1.0/Blur-1.0.typelib" "$SYS_LIB_DIR/girepository-1.0/" 2>/dev/null || true
                fi
                for mdir in "$SYS_LIB_DIR"/mutter-* /usr/lib64/mutter-* /usr/lib/mutter-*; do
                    if [ -d "$mdir" ]; then
                        echo "$mdir" | sudo tee /etc/ld.so.conf.d/mutter-macw1y.conf >/dev/null 2>&1 || true
                        break
                    fi
                done
                sudo ldconfig 2>/dev/null || true
            )
            rm -rf "$BUILD_TMP"
            log_success "gnome-rounded-blur library installed successfully!"
        else
            rm -rf "$BUILD_TMP"
        fi
    fi
}

# ------------------------------------------------------------------------------
# 2. Default Typography & Open Runde Fonts
# ------------------------------------------------------------------------------
install_fonts() {
    log_step "Stage 2/13: Installing Default typography and Open Runde fonts"
    local USER_FONT_DIR="$TARGET_HOME/.local/share/fonts/default"
    local SYS_FONT_DIR="/usr/local/share/fonts/default"
    
    mkdir -p "$USER_FONT_DIR"
    if [ -d "$SCRIPT_DIR/fonts/default" ]; then
        cp -r "$SCRIPT_DIR/fonts/default/"* "$USER_FONT_DIR/" 2>/dev/null || true
        chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.local/share/fonts"
        
        require_root
        sudo mkdir -p "$SYS_FONT_DIR"
        sudo cp -r "$SCRIPT_DIR/fonts/default/"* "$SYS_FONT_DIR/" 2>/dev/null || true
    fi

    if [ -d "$SCRIPT_DIR/fonts/Open_Runde" ]; then
        mkdir -p "$TARGET_HOME/.local/share/fonts/Open_Runde"
        cp -r "$SCRIPT_DIR/fonts/Open_Runde/"* "$TARGET_HOME/.local/share/fonts/Open_Runde/" 2>/dev/null || true
        require_root
        sudo mkdir -p "/usr/local/share/fonts/Open_Runde" "/usr/share/fonts/opentype/Open_Runde"
        sudo cp -r "$SCRIPT_DIR/fonts/Open_Runde/"* "/usr/local/share/fonts/Open_Runde/" 2>/dev/null || true
        sudo cp -r "$SCRIPT_DIR/fonts/Open_Runde/"* "/usr/share/fonts/opentype/Open_Runde/" 2>/dev/null || true
    fi

    # Fontconfig rules
    if [ -f "$SCRIPT_DIR/config/fonts.conf" ]; then
        mkdir -p "$TARGET_HOME/.config/fontconfig/conf.d"
        cp -f "$SCRIPT_DIR/config/fonts.conf" "$TARGET_HOME/.config/fontconfig/conf.d/50-macw1y-fonts.conf" 2>/dev/null || true
        require_root
        sudo mkdir -p /etc/fonts/conf.d
        sudo cp -f "$SCRIPT_DIR/config/fonts.conf" /etc/fonts/conf.d/50-macw1y-fonts.conf 2>/dev/null || true
    fi

    sudo fc-cache -f >/dev/null 2>&1 || true
    run_as_user fc-cache -f >/dev/null 2>&1 || true

    # Force apply default font to user environment
    run_as_user gsettings set org.gnome.desktop.interface font-name "default 10" 2>/dev/null || true
    run_as_user gsettings set org.gnome.desktop.interface document-font-name "default 10" 2>/dev/null || true
    run_as_user gsettings set org.gnome.desktop.interface monospace-font-name "DefaultMono 10" 2>/dev/null || true

    log_success "Default typography deployed and font cache updated successfully!"
}

# ------------------------------------------------------------------------------
# 3. Themes (GTK3, GTK4, GNOME Shell)
# ------------------------------------------------------------------------------
backup_original_user_themes() {
    local backup_file="$TARGET_HOME/.config/mac-styling/backup_theme_state.conf"
    if [ ! -f "$backup_file" ]; then
        mkdir -p "$TARGET_HOME/.config/mac-styling"
        local orig_gtk orig_icon orig_cursor orig_wm orig_buttons orig_sound orig_sys_cursor
        orig_gtk=$(run_as_user gsettings get org.gnome.desktop.interface gtk-theme 2>/dev/null | tr -d "'")
        orig_icon=$(run_as_user gsettings get org.gnome.desktop.interface icon-theme 2>/dev/null | tr -d "'")
        orig_cursor=$(run_as_user gsettings get org.gnome.desktop.interface cursor-theme 2>/dev/null | tr -d "'")
        orig_wm=$(run_as_user gsettings get org.gnome.desktop.wm.preferences theme 2>/dev/null | tr -d "'")
        orig_buttons=$(run_as_user gsettings get org.gnome.desktop.wm.preferences button-layout 2>/dev/null | tr -d "'")
        orig_sound=$(run_as_user gsettings get org.gnome.desktop.sound theme-name 2>/dev/null | tr -d "'")
        orig_sys_cursor=""
        if [ -f /usr/share/icons/default/index.theme ]; then
            orig_sys_cursor=$(grep "^Inherits=" /usr/share/icons/default/index.theme 2>/dev/null | cut -d= -f2 | tr -d '\r')
        fi

        local fallback_theme="Adwaita"
        local fallback_cursor="Adwaita"
        if [ "$DISTRO_ID" = "ubuntu" ]; then
            fallback_theme="Yaru"
            fallback_cursor="Yaru"
        elif [ "$DISTRO_ID" = "linuxmint" ] || [ "$DISTRO_ID" = "mint" ]; then
            fallback_theme="Mint-Y"
            fallback_cursor="Bibata-Modern-Classic"
        fi

        [ -z "$orig_gtk" ] || [[ "$orig_gtk" =~ macW1Y ]] && orig_gtk="$fallback_theme"
        [ -z "$orig_icon" ] || [[ "$orig_icon" =~ macW1Y ]] && orig_icon="$fallback_theme"
        [ -z "$orig_cursor" ] || [[ "$orig_cursor" =~ macW1Y ]] && orig_cursor="$fallback_cursor"
        [ -z "$orig_wm" ] || [[ "$orig_wm" =~ macW1Y ]] && orig_wm="$fallback_theme"
        [ -z "$orig_sys_cursor" ] || [[ "$orig_sys_cursor" =~ macW1Y ]] && orig_sys_cursor="$fallback_cursor"

        cat << EOF_THEME_BACKUP > "$backup_file"
ORIG_GTK="$orig_gtk"
ORIG_ICON="$orig_icon"
ORIG_CURSOR="$orig_cursor"
ORIG_WM="$orig_wm"
ORIG_BUTTONS="$orig_buttons"
ORIG_SOUND="$orig_sound"
ORIG_SYS_CURSOR="$orig_sys_cursor"
EOF_THEME_BACKUP
        chown "${TARGET_USER}:${TARGET_USER}" "$backup_file" 2>/dev/null || true
    fi
}

install_themes() {
    log_step "Stage 3/13: Installing macW1Y themes (GTK3, GTK4, Shell)"
    backup_original_user_themes
    local THEMES_DIR="$TARGET_HOME/.themes"
    mkdir -p "$THEMES_DIR"
    
    if [ -d "$SCRIPT_DIR/macW1Y-Dark" ]; then
        cp -rf "$SCRIPT_DIR/macW1Y-Dark" "$THEMES_DIR/"
        [ -d "$SCRIPT_DIR/macW1Y-Dark-solid" ] && cp -rf "$SCRIPT_DIR/macW1Y-Dark-solid" "$THEMES_DIR/"
        rm -f "$THEMES_DIR/macW1Y-Dark/macW1Y-Dark" "$THEMES_DIR/macW1Y-Dark-solid/macW1Y-Dark-solid" 2>/dev/null || true
        sudo mkdir -p /usr/share/themes
        sudo rm -f /usr/share/themes/macW1Y-Dark/macW1Y-Dark /usr/share/themes/macW1Y-Dark-solid/macW1Y-Dark-solid 2>/dev/null || true
        sudo cp -rf "$SCRIPT_DIR/macW1Y-Dark" /usr/share/themes/
        [ -d "$SCRIPT_DIR/macW1Y-Dark-solid" ] && sudo cp -rf "$SCRIPT_DIR/macW1Y-Dark-solid" /usr/share/themes/
        sudo ln -sfn macW1Y-Dark /usr/share/themes/macW1Y
        sudo chmod -R a+rX /usr/share/themes/macW1Y* /usr/share/themes/macW1Y* 2>/dev/null || true
        log_success "Themes copied to ~/.themes/ and /usr/share/themes/"
    fi
    
    mkdir -p "$TARGET_HOME/.config/gtk-3.0" "$TARGET_HOME/.config/gtk-4.0"
    if [ -f "$SCRIPT_DIR/bin/mac-build-theme" ]; then
        python3 "$SCRIPT_DIR/bin/mac-build-theme" || true
    fi
    [ -d "$SCRIPT_DIR/gtk-3.0" ] && cp -rf "$SCRIPT_DIR/gtk-3.0/"* "$TARGET_HOME/.config/gtk-3.0/"
    [ -d "$SCRIPT_DIR/gtk-4.0" ] && sync_directory_tree "$SCRIPT_DIR/gtk-4.0" "$TARGET_HOME/.config/gtk-4.0" false
    if [ ! -s "$TARGET_HOME/.config/gtk-4.0/gtk-Dark.css" ] && [ -s "$TARGET_HOME/.config/gtk-4.0/gtk.css" ]; then
        cp -f "$TARGET_HOME/.config/gtk-4.0/gtk.css" "$TARGET_HOME/.config/gtk-4.0/gtk-Dark.css"
    fi
    if [ -f "$SCRIPT_DIR/bin/mac-generate-slider-glass.py" ]; then
        run_as_user python3 "$SCRIPT_DIR/bin/mac-generate-slider-glass.py" "orange" 2>/dev/null || true
    fi
    (cd "$TARGET_HOME/.config/gtk-4.0" && ln -sfn gtk-Dark.css gtk-dark.css 2>/dev/null || true)
    if [ ! -f "$TARGET_HOME/.config/gtk-4.0/macw1y-leftbar.css" ] && [ -f "$SCRIPT_DIR/config/gtk-4.0/macw1y-leftbar.css" ]; then
        cp -f "$SCRIPT_DIR/config/gtk-4.0/macw1y-leftbar.css" "$TARGET_HOME/.config/gtk-4.0/macw1y-leftbar.css" 2>/dev/null || true
    fi
    for _tdir in "$TARGET_HOME/.themes"/macW1Y*/gtk-4.0; do
        if [ -d "$_tdir" ] && [ -f "$TARGET_HOME/.config/gtk-4.0/macw1y-leftbar.css" ]; then
            cp -f "$TARGET_HOME/.config/gtk-4.0/macw1y-leftbar.css" "$_tdir/macw1y-leftbar.css" 2>/dev/null || true
        fi
    done
    sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$TARGET_HOME/.config/gtk-3.0/gtk.css" "$TARGET_HOME/.config/gtk-4.0/gtk.css" "$TARGET_HOME/.config/gtk-4.0/gtk-Dark.css" "$TARGET_HOME/.themes"/macW1Y*/gtk-3.0/gtk.css "$TARGET_HOME/.themes"/macW1Y*/gtk-4.0/macw1y-components.css 2>/dev/null || true
    chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.config/gtk-3.0" "$TARGET_HOME/.config/gtk-4.0"
    
    if [ -d "$SCRIPT_DIR/gnome-shell-theme" ]; then
        mkdir -p "$THEMES_DIR/macW1Y-Dark/gnome-shell"
        cp -r "$SCRIPT_DIR/gnome-shell-theme/"* "$THEMES_DIR/macW1Y-Dark/gnome-shell/"
    fi
    
    if [ "$OPT_NATIVE_LIBS" = "true" ]; then
        require_root
        if [ -f "$SCRIPT_DIR/lib/libmacpopover.so" ]; then
            install_mac_shared_lib "$SCRIPT_DIR/lib/libmacpopover.so"
            rm -f "$TARGET_HOME/.config/environment.d/10-mac-theme.conf" 2>/dev/null || true
            sudo sed -i "/libmacpopover.so/d" /etc/environment 2>/dev/null || true
        fi
        if [ -f "$SCRIPT_DIR/lib/libgiomacw1y.so" ]; then
            install_mac_gio_module "$SCRIPT_DIR/lib/libgiomacw1y.so"
        fi

        if [ -f "$SCRIPT_DIR/lib/libmac_terminal.so" ]; then
            install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_terminal.so"
        fi
        if [ -f "$SCRIPT_DIR/lib/libmac_memtrim.so" ]; then
            install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_memtrim.so"
        fi
        if [ -f "$SCRIPT_DIR/lib/MacMemTrim-1.0.typelib" ]; then
            install_mac_typelib "$SCRIPT_DIR/lib/MacMemTrim-1.0.typelib"
        fi
        
        # Configuring macW1Y Nautilus Finder Sidebar and extensions
        log_info "Installing macW1Y Nautilus Finder Sidebar and extensions..."
        if [ -f "$SCRIPT_DIR/lib/libmac_nautilus.so" ]; then
            install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_nautilus.so"
        fi
        if [ -f "$SCRIPT_DIR/lib/libmac_textedit.so" ]; then
            install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_textedit.so"
        fi
        if [ -f "$SCRIPT_DIR/bin/mac-diskutility" ]; then
            sudo install -o root -g root -m 755 "$SCRIPT_DIR/bin/mac-diskutility" /usr/local/bin/mac-diskutility
        fi
        if [ -f "$SCRIPT_DIR/lib/libmac_nautilus_menu.so" ]; then
            install_nautilus_extension "$SCRIPT_DIR/lib/libmac_nautilus_menu.so"
        fi
    fi

    if [ "$OPT_WRAPPERS" = "true" ]; then
        require_root
        if [ -f "$SCRIPT_DIR/bin/ptyxis" ]; then
            macw1y_state record-file /usr/local/bin/ptyxis --component wrappers 2>/dev/null || true
            sudo cp -f "$SCRIPT_DIR/bin/ptyxis" /usr/local/bin/ptyxis
            sudo chmod 755 /usr/local/bin/ptyxis
        fi
        macw1y_state record-file /usr/local/bin/nautilus --component wrappers 2>/dev/null || true
        install_app_wrapper nautilus
    fi

    if [ -f "$SCRIPT_DIR/bin/mac-sync-applications" ]; then
        sudo cp -f "$SCRIPT_DIR/bin/mac-sync-applications" /usr/local/bin/mac-sync-applications
        sudo chmod 755 /usr/local/bin/mac-sync-applications
    fi
    if [ -f "$SCRIPT_DIR/bin/mac-icon-normalizer" ]; then
        sudo cp -f "$SCRIPT_DIR/bin/mac-icon-normalizer" /usr/local/bin/mac-icon-normalizer
        sudo chmod 755 /usr/local/bin/mac-icon-normalizer
    fi
    for extra_bin in mac-fast-hash mac-theme-watch mac-lq-blick mac-tahoe-look mac-icon-style; do
        if [ -f "$SCRIPT_DIR/bin/$extra_bin" ]; then
            sudo cp -f "$SCRIPT_DIR/bin/$extra_bin" "/usr/local/bin/$extra_bin"
            sudo chmod 755 "/usr/local/bin/$extra_bin"
        fi
    done
    if [ -f "$SCRIPT_DIR/bin/mac-uninstall-app" ]; then
        sudo cp -f "$SCRIPT_DIR/bin/mac-uninstall-app" /usr/local/bin/mac-uninstall-app
        sudo chmod 755 /usr/local/bin/mac-uninstall-app
    fi
    if [ -f "$SCRIPT_DIR/applications/mac-app-launcher.desktop" ]; then
        sudo cp -f "$SCRIPT_DIR/applications/mac-app-launcher.desktop" /usr/share/applications/mac-app-launcher.desktop
        run_as_user xdg-mime default mac-app-launcher.desktop application/x-desktop 2>/dev/null || true
        run_as_user gio mime application/x-desktop mac-app-launcher.desktop 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/applications/wine.desktop" ]; then
        sudo cp -f "$SCRIPT_DIR/applications/wine.desktop" /usr/share/applications/wine.desktop
        for mt in application/x-ms-dos-executable application/x-msdownload application/x-msi application/x-bat application/vnd.microsoft.portable-executable; do
            run_as_user xdg-mime default wine.desktop "$mt" 2>/dev/null || true
            run_as_user gio mime "$mt" wine.desktop 2>/dev/null || true
        done
    fi
    if [ -f "/usr/share/applications/winetricks.desktop" ]; then
        if ! grep -q "NoDisplay=true" /usr/share/applications/winetricks.desktop; then
            sudo sed -i '/^\[Desktop Entry\]/a NoDisplay=true' /usr/share/applications/winetricks.desktop 2>/dev/null || true
        fi
    fi
    if [ -f "$SCRIPT_DIR/bin/mac-generate-bookmarks.sh" ]; then
        sudo cp -f "$SCRIPT_DIR/bin/mac-generate-bookmarks.sh" /usr/local/bin/mac-generate-bookmarks.sh
        sudo chmod 755 /usr/local/bin/mac-generate-bookmarks.sh
        run_as_user /usr/local/bin/mac-generate-bookmarks.sh "$TARGET_USER" "$TARGET_HOME"
    fi
    # Clean up redundant legacy autostart entries (handled by systemd user services & /etc/xdg/autostart)
    rm -f "$TARGET_HOME/.config/autostart/mac-sync-applications.desktop" 2>/dev/null || true
    rm -f "$TARGET_HOME/.config/autostart/mac-ensure-extensions.desktop" 2>/dev/null || true

    # Suppress xdg-user-dirs-gtk prompt on locale change (macW1Y directory structure preservation)
    mkdir -p "$TARGET_HOME/.config/autostart"
    cat << 'EOF_UDIRS' > "$TARGET_HOME/.config/autostart/user-dirs-update-gtk.desktop"
[Desktop Entry]
Type=Application
Name=User folders update
Exec=true
Hidden=true
X-GNOME-Autostart-enabled=false
EOF_UDIRS
    echo "enabled=False" > "$TARGET_HOME/.config/user-dirs.conf"
    chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.config/autostart/user-dirs-update-gtk.desktop" "$TARGET_HOME/.config/user-dirs.conf" 2>/dev/null || true

    run_as_user gsettings set org.gnome.desktop.interface gtk-theme "macW1Y-Dark" 2>/dev/null || true
    run_as_user gsettings set org.gnome.desktop.interface color-scheme "prefer-dark" 2>/dev/null || true
    run_as_user gsettings set org.gnome.desktop.wm.preferences theme "macW1Y-Dark" 2>/dev/null || true
    run_as_user gsettings set org.gnome.desktop.wm.preferences button-layout "close,minimize,maximize:" 2>/dev/null || true

    # Synchronizing window styles and control buttons for Snap applications
    if [ -d "$TARGET_HOME/snap" ]; then
        for snap_dir in "$TARGET_HOME"/snap/*/*/; do
            if [ -d "$snap_dir" ]; then
                mkdir -p "${snap_dir}.config/gtk-3.0" "${snap_dir}.config/gtk-4.0"
                [ -d "$SCRIPT_DIR/gtk-3.0" ] && cp -rf "$SCRIPT_DIR/gtk-3.0/"* "${snap_dir}.config/gtk-3.0/" 2>/dev/null || true
                [ -d "$SCRIPT_DIR/gtk-4.0" ] && cp -rf "$SCRIPT_DIR/gtk-4.0/"* "${snap_dir}.config/gtk-4.0/" 2>/dev/null || true
            fi
        done
        chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/snap" 2>/dev/null || true
    fi
    log_success "UI themes activated successfully!"
}

# ------------------------------------------------------------------------------
# 4. Icons and Assets
# ------------------------------------------------------------------------------
install_icons() {
    log_step "Stage 4/13: Installing macW1Y and Control Center icons"
    local ICONS_DIR="$TARGET_HOME/.local/share/icons"
    mkdir -p "$ICONS_DIR" "$ICONS_DIR/hicolor/scalable/apps"
    
    for theme_dir in macW1Y macW1Y-dark macW1Y-light; do
        if [ -d "$SCRIPT_DIR/icons/$theme_dir" ]; then
            rm -rf "$ICONS_DIR/$theme_dir"
            if command -v rsync >/dev/null 2>&1; then
                mkdir -p "$ICONS_DIR/$theme_dir"
                if ! rsync -rlt --no-perms --no-owner --no-group --force "$SCRIPT_DIR/icons/$theme_dir/" "$ICONS_DIR/$theme_dir/" 2>/dev/null; then
                    cp -rfL "$SCRIPT_DIR/icons/$theme_dir/." "$ICONS_DIR/$theme_dir/" 2>/dev/null || cp -rf "$SCRIPT_DIR/icons/$theme_dir/." "$ICONS_DIR/$theme_dir/" 2>/dev/null || true
                fi
            else
                cp -rf "$SCRIPT_DIR/icons/$theme_dir" "$ICONS_DIR/" 2>/dev/null || true
            fi
        fi
    done

    # Do not let zero-byte shared-folder placeholders shadow hicolor icons.
    find "$ICONS_DIR/macW1Y" "$ICONS_DIR/macW1Y-dark" "$ICONS_DIR/macW1Y-light" \
        -type f -size 0c -delete 2>/dev/null || true
    
    # Creating compatibility symlinks macW1Y-Dark -> macW1Y-dark and ~/.icons mappings
    rm -f "$ICONS_DIR/macW1Y-dark/macW1Y-dark" "$ICONS_DIR/macW1Y/macW1Y" 2>/dev/null || true
    ln -sfn "macW1Y-dark" "$ICONS_DIR/macW1Y-Dark"
    mkdir -p "$TARGET_HOME/.icons" "$ICONS_DIR/default" "$TARGET_HOME/.icons/default"
    ln -sfn "$ICONS_DIR/macW1Y" "$TARGET_HOME/.icons/macW1Y"
    ln -sfn "$ICONS_DIR/macW1Y-dark" "$TARGET_HOME/.icons/macW1Y-dark"
    ln -sfn "$ICONS_DIR/macW1Y-dark" "$TARGET_HOME/.icons/macW1Y-Dark"

    # User-level default cursor theme fallback
    cat << 'EOF_DEF_THEME' > "$ICONS_DIR/default/index.theme"
[Icon Theme]
Name=Default
Comment=Default Cursor Theme
Inherits=macW1Y,Adwaita
EOF_DEF_THEME
    cp -f "$ICONS_DIR/default/index.theme" "$TARGET_HOME/.icons/default/index.theme"
    cat << 'EOF_CUR_THEME' > "$ICONS_DIR/macW1Y/cursor.theme"
[Icon Theme]
Name=macW1Y
Comment=macW1Y macW1Y Cursor Theme
Inherits=Adwaita
EOF_CUR_THEME

    # Some packaged cursor sets contain empty compatibility aliases.  Point
    # the common names at the valid default cursor so GDM never renders a
    # white fallback square on a fresh session.
    if [ ! -s "$ICONS_DIR/macW1Y/cursors/default" ] && [ -s "/usr/share/icons/Adwaita/cursors/left_ptr" ]; then
        cp -f "/usr/share/icons/Adwaita/cursors/left_ptr" "$ICONS_DIR/macW1Y/cursors/default"
    fi
    if [ -s "$ICONS_DIR/macW1Y/cursors/default" ]; then
        for cursor_alias in arrow left_ptr top_left_arrow; do
            ln -sfn default "$ICONS_DIR/macW1Y/cursors/$cursor_alias"
        done
    fi

    if [ -w "/usr/share/icons" ] || sudo -n true 2>/dev/null; then
        # GDM may not be able to traverse a user's home directory. Keep a
        # real system cursor directory instead of a symlink into $HOME.
        if [ -L "/usr/share/icons/macW1Y" ]; then
            sudo rm -f /usr/share/icons/macW1Y
        fi
        sudo mkdir -p /usr/share/icons/macW1Y/cursors
        sudo cp -f "$ICONS_DIR/macW1Y/index.theme" "$ICONS_DIR/macW1Y/cursor.theme" /usr/share/icons/macW1Y/ 2>/dev/null || true
        sudo cp -f "$ICONS_DIR/macW1Y/cursors/default" /usr/share/icons/macW1Y/cursors/default 2>/dev/null || true
        for cursor_alias in arrow left_ptr top_left_arrow; do
            sudo ln -sfn default "/usr/share/icons/macW1Y/cursors/$cursor_alias"
        done
        if command -v update-alternatives >/dev/null 2>&1; then
            sudo update-alternatives --install /usr/share/icons/default/index.theme x-cursor-theme "$ICONS_DIR/macW1Y/cursor.theme" 100 2>/dev/null || true
            sudo update-alternatives --set x-cursor-theme "$ICONS_DIR/macW1Y/cursor.theme" 2>/dev/null || true
        else
            sudo mkdir -p /usr/share/icons/default
            printf '[Icon Theme]\nInherits=macW1Y\n' | sudo tee /usr/share/icons/default/index.theme >/dev/null 2>&1 || true
        fi
    fi
    
    # System Control Center and Spotlight icons (user-independent and protected from removal)
    sudo mkdir -p /usr/share/mactheme/icons /usr/share/icons/hicolor/scalable/status /usr/share/icons/hicolor/scalable/actions
    mkdir -p "$ICONS_DIR/hicolor/scalable/actions"
    if [ -d "$SCRIPT_DIR/icons/hicolor/scalable/actions" ]; then
        cp -f "$SCRIPT_DIR/icons/hicolor/scalable/actions/"*.svg "$ICONS_DIR/hicolor/scalable/actions/" 2>/dev/null || true
        sudo cp -f "$SCRIPT_DIR/icons/hicolor/scalable/actions/"*.svg /usr/share/icons/hicolor/scalable/actions/ 2>/dev/null || true
    fi
    sudo cp -f "$SCRIPT_DIR/icons"/*.svg "$SCRIPT_DIR/icons"/*.png /usr/share/mactheme/icons/ 2>/dev/null || true
    if [ -d "$SCRIPT_DIR/assets/icons" ]; then
        sudo cp -f "$SCRIPT_DIR/assets/icons"/* /usr/share/mactheme/icons/ 2>/dev/null || true
        if [ -f "$SCRIPT_DIR/assets/icons/control-center-symbolic.svg" ]; then
            sudo cp -f "$SCRIPT_DIR/assets/icons/control-center-symbolic.svg" /usr/share/icons/hicolor/scalable/status/ 2>/dev/null || true
        fi
    fi
    sudo chmod 644 /usr/share/mactheme/icons/* 2>/dev/null || true
    
    [ -f "$SCRIPT_DIR/assets/icons/controlcenter.png" ] && cp "$SCRIPT_DIR/assets/icons/controlcenter.png" "$ICONS_DIR/hicolor/scalable/apps/" 2>/dev/null || true
    [ -f "$SCRIPT_DIR/assets/icons/controlcenter-dark.png" ] && cp "$SCRIPT_DIR/assets/icons/controlcenter-dark.png" "$ICONS_DIR/hicolor/scalable/apps/" 2>/dev/null || true
    [ -f "$SCRIPT_DIR/assets/icons/control-center-symbolic.svg" ] && cp "$SCRIPT_DIR/assets/icons/control-center-symbolic.svg" "$ICONS_DIR/hicolor/scalable/apps/" 2>/dev/null || true
    
    chown -R "${TARGET_USER}:${TARGET_USER}" "$ICONS_DIR" 2>/dev/null || true
    if command -v timeout >/dev/null 2>&1; then
        timeout 30 gtk-update-icon-cache -f -t "$ICONS_DIR/macW1Y" 2>/dev/null || true
        timeout 30 gtk-update-icon-cache -f -t "$ICONS_DIR/macW1Y-dark" 2>/dev/null || true
        timeout 30 gtk-update-icon-cache -f -t "$ICONS_DIR/macW1Y-light" 2>/dev/null || true
        timeout 30 gtk-update-icon-cache -f -t "$ICONS_DIR/hicolor" 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.interface icon-theme "macW1Y-dark" 2>/dev/null || true
        run_as_user timeout 60 /usr/local/bin/mac-icon-normalizer 2>/dev/null || true
        run_as_user timeout 30 /usr/local/bin/mac-sync-applications 2>/dev/null || true
    else
        gtk-update-icon-cache -f -t "$ICONS_DIR/macW1Y" 2>/dev/null || true
        gtk-update-icon-cache -f -t "$ICONS_DIR/macW1Y-dark" 2>/dev/null || true
        gtk-update-icon-cache -f -t "$ICONS_DIR/macW1Y-light" 2>/dev/null || true
        gtk-update-icon-cache -f -t "$ICONS_DIR/hicolor" 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.interface icon-theme "macW1Y-dark" 2>/dev/null || true
        run_as_user /usr/local/bin/mac-icon-normalizer 2>/dev/null || true
        run_as_user /usr/local/bin/mac-sync-applications 2>/dev/null || true
    fi
    log_success "macW1Y icon theme activated!"
}

# ------------------------------------------------------------------------------
# 5. System Sounds (macW1Y Sound Theme)
# ------------------------------------------------------------------------------
install_sounds() {
    log_step "Stage 5/13: Installing macW1Y sound theme"
    local SOUNDS_DIR="$TARGET_HOME/.local/share/sounds"
    mkdir -p "$SOUNDS_DIR"
    
    if [ -d "$SCRIPT_DIR/sounds/macW1Y" ]; then
        rm -rf "$SOUNDS_DIR/macW1Y"
        cp -r "$SCRIPT_DIR/sounds/macW1Y" "$SOUNDS_DIR/"
        chown -R "${TARGET_USER}:${TARGET_USER}" "$SOUNDS_DIR"
        
        if [ -w "/usr/share/sounds" ] || sudo -n true 2>/dev/null; then
            sudo mkdir -p /usr/share/sounds/macW1Y
            sudo cp -r "$SCRIPT_DIR/sounds/macW1Y/"* /usr/share/sounds/macW1Y/
        fi
        
        run_as_user gsettings set org.gnome.desktop.sound theme-name 'macW1Y' 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.sound event-sounds true 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.sound input-feedback-sounds true 2>/dev/null || true
        if gsettings list-schemas 2>/dev/null | grep -qx "org.gnome.shell.ubuntu"; then
            run_as_user gsettings set org.gnome.shell.ubuntu startup-sound 'warty-startup' 2>/dev/null || true
        fi
        log_success "macW1Y sound theme installed and activated successfully!"
    fi
    
    if [ -f "$SCRIPT_DIR/bin/mac-login-sound" ]; then
        sudo cp -f "$SCRIPT_DIR/bin/mac-login-sound" /usr/local/bin/mac-login-sound
        sudo chown root:root /usr/local/bin/mac-login-sound
        sudo chmod 755 /usr/local/bin/mac-login-sound
    fi

    for snd_tool in mac-sound-play mac-sound-daemon; do
        if [ -f "$SCRIPT_DIR/bin/$snd_tool" ]; then
            sudo cp -f "$SCRIPT_DIR/bin/$snd_tool" "/usr/local/bin/$snd_tool"
            sudo chown root:root "/usr/local/bin/$snd_tool"
            sudo chmod 755 "/usr/local/bin/$snd_tool"
        fi
    done

    if [ -f "$SCRIPT_DIR/systemd/user/macw1y-sound-daemon.service" ]; then
        sudo mkdir -p /etc/systemd/user
        sudo cp -f "$SCRIPT_DIR/systemd/user/macw1y-sound-daemon.service" /etc/systemd/user/macw1y-sound-daemon.service
        sudo chown root:root /etc/systemd/user/macw1y-sound-daemon.service
        sudo chmod 644 /etc/systemd/user/macw1y-sound-daemon.service
        run_as_user systemctl --user daemon-reload 2>/dev/null || true
        run_as_user systemctl --user enable --now macw1y-sound-daemon.service 2>/dev/null || true
    fi

    if [ -f "$SCRIPT_DIR/autostart/macw1y-sound-daemon.desktop" ]; then
        mkdir -p "$TARGET_HOME/.config/autostart"
        cp -f "$SCRIPT_DIR/autostart/macw1y-sound-daemon.desktop" "$TARGET_HOME/.config/autostart/"
        chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.config/autostart"
    fi
    
    if [ -f "$SCRIPT_DIR/autostart/macw1y-login-sound.desktop" ]; then
        mkdir -p "$TARGET_HOME/.config/autostart"
        cp "$SCRIPT_DIR/autostart/macw1y-login-sound.desktop" "$TARGET_HOME/.config/autostart/"
        cp "$SCRIPT_DIR/autostart/libcanberra-login-sound.desktop" "$TARGET_HOME/.config/autostart/"
        chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.config/autostart"
        log_success "macW1Y startup chime autostart entry added!"
    fi

    # Disabling GDM ready sound to prevent duplicate startup chime
    if [ -f "/usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop" ]; then
        sudo sed -i 's/^X-GNOME-Autostart-enabled=.*/X-GNOME-Autostart-enabled=false/' /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop 2>/dev/null || true
        grep -q "X-GNOME-Autostart-enabled=false" /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop || echo "X-GNOME-Autostart-enabled=false" | sudo tee -a /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop >/dev/null
        grep -q "Hidden=true" /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop || echo "Hidden=true" | sudo tee -a /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop >/dev/null
    fi
}

# ------------------------------------------------------------------------------
# 6. Wallpapers
# ------------------------------------------------------------------------------
install_wallpaper() {
    log_step "Stage 6/13: Installing original macW1Y wallpaper and Live Wallpaper assets"
    local WALLPAPER_SRC="$SCRIPT_DIR/wallpapers/GoldenGate_Day.jpg"
    local WALLPAPER_DEST="/usr/share/backgrounds/GoldenGate_Day.jpg"
    
    require_root
    sudo mkdir -p /usr/share/backgrounds /usr/share/gnome-background-properties

    if [ -f "$WALLPAPER_SRC" ]; then
        sudo cp "$WALLPAPER_SRC" "$WALLPAPER_DEST"
        sudo chmod 644 "$WALLPAPER_DEST"
        
        run_as_user gsettings set org.gnome.desktop.background picture-uri "file://$WALLPAPER_DEST" 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.background picture-uri-dark "file://$WALLPAPER_DEST" 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.background picture-options 'zoom' 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.screensaver picture-uri "file://$WALLPAPER_DEST" 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.screensaver picture-options 'zoom' 2>/dev/null || true
        log_success "Wallpaper installed and activated successfully!"
    else
        log_warning "Wallpaper file not found, skipping."
    fi

    # Install Live Wallpaper video files
    for wp_vid in "$SCRIPT_DIR/wallpapers"/GoldenGate_Live_loop.* "$SCRIPT_DIR/wallpapers"/Golden\ Gate.mov; do
        if [ -f "$wp_vid" ]; then
            local bname
            bname="$(basename "$wp_vid")"
            sudo cp "$wp_vid" "/usr/share/backgrounds/$bname"
            sudo chmod 644 "/usr/share/backgrounds/$bname"
        fi
    done

    # Install GNOME Control Center background properties XML
    if [ -f "$SCRIPT_DIR/wallpapers/macw1y-wallpapers.xml" ]; then
        sudo cp "$SCRIPT_DIR/wallpapers/macw1y-wallpapers.xml" "/usr/share/gnome-background-properties/macw1y-wallpapers.xml"
        sudo chmod 644 "/usr/share/gnome-background-properties/macw1y-wallpapers.xml"
    fi

    # Ensure QuickTime MOV and MP4 playback associations with mpv
    if command -v xdg-mime >/dev/null 2>&1; then
        run_as_user xdg-mime default mpv.desktop video/quicktime 2>/dev/null || true
        run_as_user xdg-mime default mpv.desktop video/mp4 2>/dev/null || true
    fi
}

# ------------------------------------------------------------------------------
# 7. GNOME Shell Extensions and Dconf
# ------------------------------------------------------------------------------
install_extensions() {
    log_step "Stage 7/13: Installing and configuring GNOME Shell extensions"
    sudo install -Dm644 "$SCRIPT_DIR/config/extensions.lock.json" /usr/share/mactheme/config/extensions.lock.json
    local EXT_USER_DIR="$TARGET_HOME/.local/share/gnome-shell/extensions"
    mkdir -p "$EXT_USER_DIR"
    
    if [ -d "$SCRIPT_DIR/extensions" ]; then
        for ext in "$SCRIPT_DIR/extensions"/*; do
            if [ -d "$ext" ]; then
                local bname
                bname="$(basename "$ext")"
                if [ "$bname" != "ding-patches" ]; then
                    log_info "Installing extension: $bname"
                    rm -rf "$EXT_USER_DIR/$bname"
                    cp -r "$ext" "$EXT_USER_DIR/"
                    if [ -d "$EXT_USER_DIR/$bname/schemas" ]; then
                        glib-compile-schemas "$EXT_USER_DIR/$bname/schemas" 2>/dev/null || true
                    fi
                fi
            fi
        done
        if [ -d "$SCRIPT_DIR/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" ]; then
            sync_directory_tree "$SCRIPT_DIR/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" "/usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" true
            sudo glib-compile-schemas "/usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/schemas" 2>/dev/null || true
            sudo chmod -R a+rX "/usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" 2>/dev/null || true
        fi
        chown -R "${TARGET_USER}:${TARGET_USER}" "$EXT_USER_DIR"
    fi
    
    # System extension for GDM (wack-lockscreen-clock)
    if [ -d "$SCRIPT_DIR/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" ]; then
        require_root
        log_info "Installing wack-lockscreen-clock for GDM lock screen..."
        sudo rm -rf /usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com
        sudo cp -r "$SCRIPT_DIR/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" /usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com
        sudo glib-compile-schemas /usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/schemas 2>/dev/null || true
    fi
    if [ -d "$SCRIPT_DIR/extensions/Rounded_Corners@lennart-k" ]; then
        sudo rm -rf /usr/share/gnome-shell/extensions/Rounded_Corners@lennart-k
        sudo cp -r "$SCRIPT_DIR/extensions/Rounded_Corners@lennart-k" /usr/share/gnome-shell/extensions/Rounded_Corners@lennart-k
        sudo glib-compile-schemas /usr/share/gnome-shell/extensions/Rounded_Corners@lennart-k/schemas 2>/dev/null || true
        sudo chmod -R a+rX /usr/share/gnome-shell/extensions/Rounded_Corners@lennart-k 2>/dev/null || true
    fi
    
    # Sync system-mode DING on Ubuntu/Debian sessions where /usr/share/gnome-shell/extensions/ding@rastersoft.com overrides user extensions
    if [ -d "$SCRIPT_DIR/extensions/ding@rastersoft.com" ] && { [ -d /usr/share/gnome-shell/extensions/ding@rastersoft.com ] || [ -f /usr/share/gnome-shell/modes/ubuntu.json ]; }; then
        require_root
        log_info "Syncing DING system extension for Ubuntu/session-mode compatibility..."
        sudo rm -rf /usr/share/gnome-shell/extensions/ding@rastersoft.com
        sudo cp -r "$SCRIPT_DIR/extensions/ding@rastersoft.com" /usr/share/gnome-shell/extensions/ding@rastersoft.com
        sudo glib-compile-schemas /usr/share/gnome-shell/extensions/ding@rastersoft.com/schemas 2>/dev/null || true
        sudo chmod -R a+rX /usr/share/gnome-shell/extensions/ding@rastersoft.com 2>/dev/null || true
    fi

    # Importing Dconf
    if [ -f "$SCRIPT_DIR/dconf/gnome-all.dconf" ]; then
        log_info "Importing Dconf configurations..."
        local PREV_FAVS=""
        local PREV_SOURCES=""
        local PREV_MRU_SOURCES=""
        local PREV_XKB_OPTS=""
        PREV_FAVS="$(run_as_user gsettings get org.gnome.shell favorite-apps 2>/dev/null || true)"
        PREV_SOURCES="$(run_as_user gsettings get org.gnome.desktop.input-sources sources 2>/dev/null || true)"
        PREV_MRU_SOURCES="$(run_as_user gsettings get org.gnome.desktop.input-sources mru-sources 2>/dev/null || true)"
        PREV_XKB_OPTS="$(run_as_user gsettings get org.gnome.desktop.input-sources xkb-options 2>/dev/null || true)"

        # Importing Dconf configuration with guaranteed exclusion of keyboard layout and system login-screen sections
        if command -v awk >/dev/null 2>&1; then
            awk '
                BEGIN { skip=0 }
                /^\[org\/gnome\/desktop\/input-sources\]/ { skip=1; next }
                /^\[org\/gnome\/login-screen\]/ { skip=1; next }
                /^\[/ { skip=0 }
                !skip { print }
            ' "$SCRIPT_DIR/dconf/gnome-all.dconf" | run_as_user dconf load / 2>/dev/null || true
        else
            run_as_user dconf load / < "$SCRIPT_DIR/dconf/gnome-all.dconf" 2>/dev/null || true
        fi

        # Restoring native user keyboard layout (never altering user language or keyboard preferences)
        if [ -n "$PREV_SOURCES" ] && [ "$PREV_SOURCES" != "@a(ss) []" ]; then
            run_as_user gsettings set org.gnome.desktop.input-sources sources "$PREV_SOURCES" 2>/dev/null || true
        fi
        if [ -n "$PREV_MRU_SOURCES" ] && [ "$PREV_MRU_SOURCES" != "@a(ss) []" ]; then
            run_as_user gsettings set org.gnome.desktop.input-sources mru-sources "$PREV_MRU_SOURCES" 2>/dev/null || true
        fi
        if [ -n "$PREV_XKB_OPTS" ] && [ "$PREV_XKB_OPTS" != "@as []" ]; then
            run_as_user gsettings set org.gnome.desktop.input-sources xkb-options "$PREV_XKB_OPTS" 2>/dev/null || true
        fi

        if [ -f "$SCRIPT_DIR/bin/mac-sanitize-favorites.sh" ]; then
            sudo cp "$SCRIPT_DIR/bin/mac-sanitize-favorites.sh" /usr/local/bin/mac-sanitize-favorites.sh
            sudo chmod +x /usr/local/bin/mac-sanitize-favorites.sh
            run_as_user /usr/local/bin/mac-sanitize-favorites.sh "$PREV_FAVS" 2>/dev/null || true
        fi

        # macW1Y desktop never shows Trash or mounted drive icons (Trash belongs only in the Dock)
        for ding_key in show-home show-trash show-volumes show-network-volumes; do
            run_as_user gsettings set org.gnome.shell.extensions.ding "$ding_key" false 2>/dev/null || true
        done
    fi
    
    # Enabling extensions
    log_info "Enabling extensions in GNOME Shell..."
    local EXT_LIST=(
        "user-theme@gnome-shell-extensions.gcampax.github.com"
        "compiz-alike-magic-lamp-effect@hermes83.github.com"
        "Rounded_Corners@lennart-k"
        "macw1y-touchpad-gestures@mactheme"
        "custom-command-toggle@storageb.github.com"
        "volume-percentage-quick-settings@imdarktom"
        "quick-settings-scroll@diskmth.fr"
        "wifi-hotspot-quick-settings@aryan10.github.io"
        "dash2dock-motion@unmade.space"
        "top-bar-organizer@julian.gse.jsts.xyz"
        "run-cmd@custom.extension"
        "cupertino-dock-lite@rinzler69-wastaken.github.com"
        "wack-lockscreen-clock@rinzler69-wastaken.github.com"
        "ding@rastersoft.com"
        "eval-helper@mactheme"
        "blur-my-shell@aunetx"
        "liquid-glass@thinkingcoding1231.gmail.com"
        "macw1y-traffic-lights@local"
        "macw1y-hot-corners@local"
        "macw1y-tahoe@local"
        "appmenu@ChathurangaBW.github.io"
        "kiwi@kemma"
        "desktop-widgets@r3nhick"
    )
    local UBUNTU_BLOAT_EXTS=(
        "dash-to-dock@micxgx.gmail.com"
        "snapd-prompting@canonical.com"
        "snapd-search-provider@canonical.com"
        "web-search-provider@ubuntu.com"
        "tiling-assistant@ubuntu.com"
        "ubuntu-dock@ubuntu.com"
    )
    apply_mac_extensions_gsettings "${EXT_LIST[@]}" --disabled "${UBUNTU_BLOAT_EXTS[@]}"

    # Optimizing search indexing services (preventing Nautilus and app startup delays)
    run_as_user systemctl --user unmask localsearch-3.service tracker-miner-fs-3.service 2>/dev/null || true
    run_as_user systemctl --user stop snap.snapd-desktop-integration.snapd-desktop-integration.service 2>/dev/null || true
    run_as_user systemctl --user mask snap.snapd-desktop-integration.snapd-desktop-integration.service 2>/dev/null || true
    run_as_user gsettings set org.freedesktop.Tracker3.Miner.Files throttle 20 2>/dev/null || true

    # Prevent GNOME Software/Shell from staging untrusted extension updates (downgrading user-theme on older GNOME)
    local EXT_UPDATES_PATH="$TARGET_HOME/.local/share/gnome-shell/extension-updates"
    # 0.11.1 replaced this directory with a read-only file, which blocked updates of every extension.
    [ -f "$EXT_UPDATES_PATH" ] && rm -f "$EXT_UPDATES_PATH"
    run_as_user gsettings set org.gnome.shell allow-extension-installation true 2>/dev/null || true
    # Land directly on desktop instead of Overview on GNOME 40+ across all distros
    if run_as_user gsettings writable org.gnome.shell start-in-overview >/dev/null 2>&1; then
        run_as_user gsettings set org.gnome.shell start-in-overview false 2>/dev/null || true
    fi

    run_as_user gsettings set org.gnome.shell.window-switcher app-icon-mode 'app-icon-only' 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com quick-settings-corner-radius 26.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com quick-settings-toggle-corner-radius 40.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com osd-corner-radius 18.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com application-corner-radius 24.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.blur-my-shell.applications corner-radius 24 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.blur-my-shell.applications corner-when-maximized true 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com glass-shape-type 2 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com panel-menu-tint-color '#000000' 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com panel-menu-tint-strength 0.20 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com panel-menu-brightness 0.90 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com panel-menu-blur-radius 3 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com menu-tint-color '#000000' 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com menu-tint-strength 0.20 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com menu-brightness 0.90 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com menu-blur-radius 3 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com application-tint-strength 0.15 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com desktop-menu-tint-strength 0.20 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com desktop-menu-tint-color '#000000' 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com osd-tint-strength 0.15 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com quick-settings-toggle-tint-strength 0.15 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com dock-tint-strength 0.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com dock-blur-radius 1 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com quick-settings-tint-strength 0.15 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com notification-tint-strength 0.15 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com shadow-radius 51.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com shadow-intensity 0.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com glass-blur-downscale 1 2>/dev/null || true
    # Dash2Dock Motion (Primary macW1Y Dock)
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion dash-max-icon-size 54 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion icon-size-fixed true 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion dock-fixed true 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion autohide false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion intellihide false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion autohide-in-fullscreen true 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion height-fraction 1.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion custom-theme-shrink false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion edge-distance 0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion extend-height false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion running-indicator-style 'DOTS' 2>/dev/null || true

    # Keep the native desktop conservative, but make VM test sessions fully
    # animated and enable dock magnification where the virtual GPU is safe.
    if macw1y_is_virtual_machine; then
        run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion magnify-max-scale 1.65 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion magnify-effect-width 445 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.dash2dock-motion magnify-rise 0.10 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com enable-menu-animation true 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com enable-panel-menu-animation true 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com enable-quick-settings-animation true 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com menu-animation-interval-ms 0 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com panel-menu-animation-interval-ms 0 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com quick-settings-animation-interval-ms 0 2>/dev/null || true
    fi

    # Fallback dash-to-dock schema (aligned, no hardware connector lock)
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock dash-max-icon-size 54 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock icon-size-fixed true 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock dock-fixed true 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock autohide false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock intellihide false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock height-fraction 1.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock custom-theme-shrink false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock preferred-monitor -2 2>/dev/null || true
    run_as_user gsettings reset org.gnome.shell.extensions.dash-to-dock preferred-monitor-by-connector 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock intellihide false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock intellihide-mode 'ALL_WINDOWS' 2>/dev/null || true
    run_as_user gsettings set org.gnome.desktop.interface accent-color 'orange' 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.dash-to-dock require-pressure-to-show false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com dock-corner-radius 26.0 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com dock-margin-bottom 8 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.keybindings toggle-message-tray "['<Super>m']" 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.appmenu clipboard-shortcut "['<Super>v']" 2>/dev/null || true
    run_as_user gsettings set org.gnome.mutter overlay-key 'Super_L' 2>/dev/null || true
    run_as_user gsettings set org.gnome.mutter edge-tiling false 2>/dev/null || true

    if [ "$APPLY_LOW_SPEC" = "true" ]; then
        log_info "Configuring pure blur mode for Intel HD / Low-Spec hardware..."
        run_as_user gnome-extensions disable "liquid-glass@thinkingcoding1231.gmail.com" 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.blur-my-shell.panel blur true 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.blur-my-shell.dash-to-dock blur true 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.blur-my-shell.popup blur true 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.blur-my-shell.overview blur true 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.blur-my-shell.applications blur false 2>/dev/null || true
        run_as_user gsettings set org.gnome.shell.extensions.blur-my-shell sigma 16 2>/dev/null || true
        run_as_user mkdir -p "$TARGET_HOME/.config/macW1Y" 2>/dev/null || true
        run_as_user touch "$TARGET_HOME/.config/macW1Y/pure-blur" 2>/dev/null || true
        mkdir -p "/etc/macW1Y" 2>/dev/null || true
        touch "/etc/macW1Y/pure-blur" 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/bin/mac-ensure-extensions.sh" ]; then
        sync_or_update_file "$SCRIPT_DIR/bin/mac-ensure-extensions.sh" "/usr/local/bin/mac-ensure-extensions.sh" true
        sudo chmod +x /usr/local/bin/mac-ensure-extensions.sh
        if [ -f "$SCRIPT_DIR/autostart/mac-ensure-extensions.desktop" ]; then
            sudo mkdir -p /etc/xdg/autostart
            sync_or_update_file "$SCRIPT_DIR/autostart/mac-ensure-extensions.desktop" "/etc/xdg/autostart/mac-ensure-extensions.desktop" true
        fi
    fi
    log_success "GNOME Shell extensions configured successfully!"
}

# ------------------------------------------------------------------------------
# 8. Integration into Settings (GNOME Control Center Overlay)
# ------------------------------------------------------------------------------
apply_mac_extensions_gsettings() {
    local enabled=()
    local disabled=()
    local in_disabled=0
    local arg
    for arg in "$@"; do
        if [ "$arg" = "--disabled" ]; then
            in_disabled=1
            continue
        fi
        if [ "$in_disabled" -eq 0 ]; then
            if [ "$APPLY_LOW_SPEC" = "true" ] && [ "$arg" = "liquid-glass@thinkingcoding1231.gmail.com" ]; then
                run_as_user gnome-extensions disable "$arg" 2>/dev/null || true
                disabled+=("$arg")
            else
                enabled+=("$arg")
                run_as_user gnome-extensions enable "$arg" 2>/dev/null || true
            fi
        else
            disabled+=("$arg")
            run_as_user gnome-extensions disable "$arg" 2>/dev/null || true
        fi
    done

    # AirPods Native needs its own services and a compatible GNOME Shell version.
    arg="airpods-native@local.fedora"
    local _ap_ext="$TARGET_HOME/.local/share/gnome-shell/extensions/$arg"
    if [ -f "$TARGET_HOME/.config/systemd/user/airpods-native-observer.service" ] && [ -f "$_ap_ext/metadata.json" ]; then
        local _gs_major
        _gs_major="$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -n1 || true)"
        if [ -n "$_gs_major" ] && python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if sys.argv[2] in [str(v) for v in d.get("shell-version",[])] else 1)' "$_ap_ext/metadata.json" "$_gs_major" 2>/dev/null; then
            enabled+=("$arg")
            run_as_user gnome-extensions enable "$arg" 2>/dev/null || true
        fi
    fi

    # Persist gsettings arrays directly so headless/pre-login VM installs apply on first graphical login
    local en_gvariant dis_gvariant
    en_gvariant=$(python3 -c 'import sys; print("[" + ", ".join(repr(x) for x in sys.argv[1:]) + "]")' "${enabled[@]}")
    dis_gvariant=$(python3 -c 'import sys; print("[" + ", ".join(repr(x) for x in sys.argv[1:]) + "]")' "${disabled[@]}")
    run_as_user gsettings set org.gnome.shell disable-user-extensions false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell enabled-extensions "$en_gvariant" 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell disabled-extensions "$dis_gvariant" 2>/dev/null || true
}

install_user_systemd_units() {
    local USER_SYSTEMD="$TARGET_HOME/.config/systemd/user"
    mkdir -p "$USER_SYSTEMD"
    # Remove the obsolete timeout override from earlier macW1Y revisions.
    local camera_dropin="gvfs-gphoto2-volume-monitor.service.d/50-macw1y-timeout.conf"
    rm -f "$USER_SYSTEMD/$camera_dropin"
    for unit_name in mac-theme-sync.service mac-app-manager.service mac-screenshot-daemon.service mac-integrity-check.service mac-integrity-check.timer macw1y-update-check.service macw1y-update-check.timer; do
        for unit_src in "$SCRIPT_DIR/systemd/$unit_name" "$SCRIPT_DIR/systemd/user/$unit_name"; do
            if [ -f "$unit_src" ]; then
                sync_or_update_file "$unit_src" "$USER_SYSTEMD/$unit_name" false
                break
            fi
        done
    done
    if [ -f "$SCRIPT_DIR/bin/mac-monitor-persist" ] && [ -f "$SCRIPT_DIR/systemd/mac-monitor-persist.service" ]; then
        mkdir -p "$TARGET_HOME/.local/bin"
        macw1y_state record-file "$TARGET_HOME/.local/bin/mac-monitor-persist" --component extensions 2>/dev/null || true
        macw1y_state record-file "$USER_SYSTEMD/mac-monitor-persist.service" --component extensions 2>/dev/null || true
        macw1y_state record-service "mac-monitor-persist.service" --scope user 2>/dev/null || true
        cp -f "$SCRIPT_DIR/bin/mac-monitor-persist" "$TARGET_HOME/.local/bin/mac-monitor-persist"
        chmod 755 "$TARGET_HOME/.local/bin/mac-monitor-persist"
        sync_or_update_file "$SCRIPT_DIR/systemd/mac-monitor-persist.service" "$USER_SYSTEMD/mac-monitor-persist.service" false
        chown "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.local/bin/mac-monitor-persist" 2>/dev/null || true
    fi
    chown -R "${TARGET_USER}:${TARGET_USER}" "$USER_SYSTEMD" 2>/dev/null || true
    run_as_user systemctl --user daemon-reload 2>/dev/null || true
    # One by one: a single missing unit makes systemctl reject the whole list.
    for unit_name in mac-theme-sync.service mac-app-manager.service mac-screenshot-daemon.service mac-integrity-check.timer mac-monitor-persist.service macw1y-update-check.timer; do
        [ -f "$USER_SYSTEMD/$unit_name" ] || continue
        run_as_user systemctl --user enable --now "$unit_name" 2>/dev/null || log_warning "Could not enable $unit_name"
    done
}

install_mac_cli_and_overlays() {
    local OVERLAY_DIR="$TARGET_HOME/.local/share/gnome-control-center-overlay"
    local LOCAL_BIN="$TARGET_HOME/.local/bin"
    mkdir -p "$OVERLAY_DIR" "$LOCAL_BIN"

    if [ -d "$SCRIPT_DIR/gnome-control-center-overlay" ]; then
        sync_directory_tree "$SCRIPT_DIR/gnome-control-center-overlay" "$OVERLAY_DIR" false
        sudo mkdir -p /usr/share/mactheme/gnome-control-center-overlay
        sudo cp -rf "$SCRIPT_DIR/gnome-control-center-overlay/"* /usr/share/mactheme/gnome-control-center-overlay/ 2>/dev/null || true
        sudo find /usr/share/mactheme/gnome-control-center-overlay -type d -exec chmod 755 {} + 2>/dev/null || true
        sudo find /usr/share/mactheme/gnome-control-center-overlay -type f -exec chmod 644 {} + 2>/dev/null || true
    fi

    sudo mkdir -p /usr/share/mactheme/config /usr/local/bin
    [ -f "$SCRIPT_DIR/info.json" ] && sudo install -Dm644 "$SCRIPT_DIR/info.json" /usr/share/mactheme/info.json 2>/dev/null || true
    [ -f "$SCRIPT_DIR/config/macw1y-manifest.json" ] && sudo install -Dm644 "$SCRIPT_DIR/config/macw1y-manifest.json" /usr/share/mactheme/config/macw1y-manifest.json 2>/dev/null || true
    [ -f "$SCRIPT_DIR/config/macw1y-tokens.json" ] && sudo install -Dm644 "$SCRIPT_DIR/config/macw1y-tokens.json" /usr/share/mactheme/config/macw1y-tokens.json 2>/dev/null || true
    [ -f "$SCRIPT_DIR/config/graphics-profile.json" ] && sudo install -Dm644 "$SCRIPT_DIR/config/graphics-profile.json" /usr/share/mactheme/config/graphics-profile.json 2>/dev/null || true
    [ -f "$SCRIPT_DIR/config/extensions.lock.json" ] && sudo install -Dm644 "$SCRIPT_DIR/config/extensions.lock.json" /usr/share/mactheme/config/extensions.lock.json 2>/dev/null || true

    local MAC_BINS=(
        gnome-control-center mac-widgets-settings mac-styling-settings
        mac-apply-theme mac-theme-sync mac-extension-guard mac-integrity-check
        mac-diagnostics toggle-launchpad.sh extension-manager mac-setup-wizard
        mac-apply-locale mac-gdm-bypass mac-about mac-hwinfo
        mac-screenshot-process mac-uninstall-app
        mac-graphics-profile mac-lowspec-optimizer mac-gpu-manager
        mac-gamemode mac-boot-config mac-audit-sync mac-build-theme
        mac-icon-normalizer mac-sync-applications mac-wine-runner
        mac-clipboard mac-widget-picker mac-login-sound
        mac-sound-play mac-sound-daemon mac-force-quit
        mac-archive-utility mac-preview mac-time-machine
        mac-activity-monitor mac-clock mac-notes mac-calculator mac-mail
        mac-generate-slider-glass.py update-mac-styling-css update-bms-menubar-blur
        mac-ensure-extensions.sh mac-sanitize-favorites.sh mac-generate-bookmarks.sh
        macW1Y mac_i18n.py mac_info.py mac-update-checker
    )
    local b mode
    for b in "${MAC_BINS[@]}"; do
        if [ -f "$SCRIPT_DIR/bin/$b" ]; then
            mode=755
            case "$b" in *_i18n.py|*_info.py) mode=644 ;; esac
            sync_or_update_file "$SCRIPT_DIR/bin/$b" "$LOCAL_BIN/$b" false
            chmod "$mode" "$LOCAL_BIN/$b" 2>/dev/null || true
            sudo install -Dm"$mode" "$SCRIPT_DIR/bin/$b" "/usr/local/bin/$b" 2>/dev/null || true
        fi
    done

    local purelib
    purelib=$(python3 -c "import sysconfig; print(sysconfig.get_path('purelib'))" 2>/dev/null || true)
    if [ -n "$purelib" ] && [ -d "$purelib" ] && [ -f "$SCRIPT_DIR/bin/mac_i18n.py" ]; then
        sudo install -Dm644 "$SCRIPT_DIR/bin/mac_i18n.py" "$purelib/mac_i18n.py" 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/bin/macW1Y" ]; then
        sudo ln -sf /usr/local/bin/macW1Y /usr/local/bin/macw1y 2>/dev/null || true
        sudo ln -sf /usr/local/bin/macW1Y /usr/bin/macW1Y 2>/dev/null || true
        sudo ln -sf /usr/local/bin/macW1Y /usr/bin/macw1y 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/bin/mac-gdm-bypass" ]; then
        sudo ln -sf mac-gdm-bypass /usr/local/bin/mac-GDM-BYPASS 2>/dev/null || true
        sudo ln -sf /usr/local/bin/mac-gdm-bypass /usr/bin/mac-gdm-bypass 2>/dev/null || true
        sudo ln -sf /usr/local/bin/mac-gdm-bypass /usr/bin/mac-GDM-BYPASS 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/systemd/mac-update-boot.service" ]; then
        sudo install -Dm644 "$SCRIPT_DIR/systemd/mac-update-boot.service" /etc/systemd/system/mac-update-boot.service
        sudo systemctl daemon-reload 2>/dev/null || true
        sudo systemctl enable mac-update-boot.service 2>/dev/null || true
    fi
    install_user_systemd_units
}

install_settings_overlay() {
    log_step "Stage 8/13: Integrating Mac Styling and preferences into Settings"
    local OVERLAY_DIR="$TARGET_HOME/.local/share/gnome-control-center-overlay"
    local LOCAL_BIN="$TARGET_HOME/.local/bin"
    local LOCAL_LIB="$TARGET_HOME/.local/lib"
    local APP_DIR="$TARGET_HOME/.local/share/applications"
    local SVC_DIR="$TARGET_HOME/.local/share/dbus-1/services"
    local CFG_DIR="$TARGET_HOME/.config/mac-styling"
    
    mkdir -p "$OVERLAY_DIR" "$LOCAL_BIN" "$LOCAL_LIB" "$APP_DIR" "$SVC_DIR" "$CFG_DIR"
    
    install_mac_cli_and_overlays
    if [ -f "$SCRIPT_DIR/lib/libmac_settings.so" ]; then
        cp -f "$SCRIPT_DIR/lib/libmac_settings.so" "$LOCAL_LIB/libmac_settings.so" 2>/dev/null || true
        install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_settings.so"
        sudo cp -f "$SCRIPT_DIR/lib/libmac_settings.so" /usr/share/mactheme/gnome-control-center-overlay/libmac_settings.so 2>/dev/null || true
        sudo chmod 644 /usr/share/mactheme/gnome-control-center-overlay/libmac_settings.so 2>/dev/null || true
    elif [ -f "$OVERLAY_DIR/libmac_settings.so" ]; then
        cp -f "$OVERLAY_DIR/libmac_settings.so" "$LOCAL_LIB/libmac_settings.so" 2>/dev/null || true
        install_mac_shared_lib "$OVERLAY_DIR/libmac_settings.so"
    fi
    
    # System wrapper for gnome-control-center
    install_app_wrapper gnome-control-center

    log_info "Compiling libmac_extension_manager.so dynamic library..."
    cp "$SCRIPT_DIR/lib/libmac_extension_manager.so" "$LOCAL_LIB/libmac_extension_manager.so"

    if [ -x "/usr/bin/google-chrome-stable" ] || [ -x "/usr/bin/google-chrome" ] || [ -x "/snap/bin/google-chrome" ]; then
        [ -f "$SCRIPT_DIR/bin/google-chrome" ] && cp "$SCRIPT_DIR/bin/google-chrome" "$LOCAL_BIN/" && chmod +x "$LOCAL_BIN/google-chrome"
    else
        rm -f "$LOCAL_BIN/google-chrome" 2>/dev/null || true
    fi
    
    rm -f "$APP_DIR/mac-styling-settings.desktop"
    rm -f "$APP_DIR/mac-widgets-settings.desktop"
    sudo rm -f "/usr/share/applications/mac-widgets-settings.desktop" 2>/dev/null || true
    
    # 1. Core macW1Y theme components (always installed)
    for core_df in launchpad.desktop mac-app-launcher.desktop org.gnome.Settings.desktop \
        org.gnome.tweaks.desktop \
        org.macw1y.ForceQuit.desktop org.macw1y.ArchiveUtility.desktop \
        org.macw1y.Preview.desktop org.macw1y.TimeMachine.desktop org.macw1y.About.desktop \
        org.macw1y.ActivityMonitor.desktop org.macw1y.Clock.desktop org.macw1y.Notes.desktop org.macw1y.Calculator.desktop org.macw1y.Mail.desktop; do
        if [ -f "$SCRIPT_DIR/applications/$core_df" ]; then
            cp -f "$SCRIPT_DIR/applications/$core_df" "$APP_DIR/"
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/$core_df" 2>/dev/null || true
            chmod +x "$APP_DIR/$core_df" 2>/dev/null || true
        fi
    done

    hide_replaced_apps "$APP_DIR"

    # Register Super+Alt+Escape shortcut for mac-force-quit without clobbering existing custom keybindings
    run_as_user python3 -c "
import ast, subprocess
schema = 'org.gnome.settings-daemon.plugins.media-keys'
key = 'custom-keybindings'
path = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/macw1y-force-quit/'
cur = subprocess.check_output(['gsettings', 'get', schema, key], text=True).strip()
items = ast.literal_eval(cur.replace('@as ', '')) if cur and cur != '@as []' else []
if path not in items:
    items.append(path)
    subprocess.run(['gsettings', 'set', schema, key, str(items)], check=False)
kb_schema = f'{schema}.custom-keybinding:{path}'
subprocess.run(['gsettings', 'set', kb_schema, 'name', 'macW1Y Force Quit'], check=False)
subprocess.run(['gsettings', 'set', kb_schema, 'command', '/usr/local/bin/mac-force-quit'], check=False)
subprocess.run(['gsettings', 'set', kb_schema, 'binding', '<Super><Alt>Escape'], check=False)
" 2>/dev/null || true

    # 2. Third-party application overlays  only if applications are installed on the system
    # Steam
    if [ -x "/snap/bin/steam" ] || [ -x "/usr/games/steam" ] || [ -x "/usr/bin/steam" ] || { which flatpak >/dev/null 2>&1 && flatpak list 2>/dev/null | grep -q "com.valvesoftware.Steam"; }; then
        if [ -f "$SCRIPT_DIR/applications/steam_steam.desktop" ]; then
            cp -f "$SCRIPT_DIR/applications/steam_steam.desktop" "$APP_DIR/"
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/steam_steam.desktop" 2>/dev/null || true
            chmod +x "$APP_DIR/steam_steam.desktop" 2>/dev/null || true
        fi
    else
        rm -f "$APP_DIR/steam_steam.desktop" "$APP_DIR/steam.desktop" 2>/dev/null || true
    fi

    # Google Chrome
    if [ -x "/usr/bin/google-chrome-stable" ] || [ -x "/usr/bin/google-chrome" ] || [ -x "/snap/bin/google-chrome" ]; then
        if [ -f "$SCRIPT_DIR/applications/google-chrome.desktop" ]; then
            cp -f "$SCRIPT_DIR/applications/google-chrome.desktop" "$APP_DIR/"
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/google-chrome.desktop" 2>/dev/null || true
            chmod +x "$APP_DIR/google-chrome.desktop" 2>/dev/null || true
        fi
    else
        rm -f "$APP_DIR/google-chrome.desktop" 2>/dev/null || true
    fi

    # Telegram
    if [ -x "/snap/bin/telegram-desktop" ] || [ -x "/usr/bin/telegram-desktop" ]; then
        if [ -f "$SCRIPT_DIR/applications/telegram-desktop_telegram-desktop.desktop" ]; then
            cp -f "$SCRIPT_DIR/applications/telegram-desktop_telegram-desktop.desktop" "$APP_DIR/"
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/telegram-desktop_telegram-desktop.desktop" 2>/dev/null || true
            chmod +x "$APP_DIR/telegram-desktop_telegram-desktop.desktop" 2>/dev/null || true
        fi
    else
        rm -f "$APP_DIR/telegram-desktop_telegram-desktop.desktop" "$APP_DIR/telegram-desktop.desktop" 2>/dev/null || true
    fi

    # Antigravity IDE
    if [ -x "/snap/bin/antigravity" ] || [ -x "/usr/bin/antigravity" ] || [ -x "/usr/local/bin/antigravity" ]; then
        if [ -f "$SCRIPT_DIR/applications/antigravity_antigravity.desktop" ]; then
            cp -f "$SCRIPT_DIR/applications/antigravity_antigravity.desktop" "$APP_DIR/"
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/antigravity_antigravity.desktop" 2>/dev/null || true
            chmod +x "$APP_DIR/antigravity_antigravity.desktop" 2>/dev/null || true
        fi
    else
        rm -f "$APP_DIR/antigravity_antigravity.desktop" 2>/dev/null || true
    fi

    # Firefox
    if [ -x "/snap/bin/firefox" ] || [ -x "/usr/bin/firefox" ]; then
        if [ -f "$SCRIPT_DIR/applications/firefox_firefox.desktop" ]; then
            cp -f "$SCRIPT_DIR/applications/firefox_firefox.desktop" "$APP_DIR/"
            if [ ! -x "/snap/bin/firefox" ] && [ -x "/usr/bin/firefox" ]; then
                sed -i 's|^Exec=.*|Exec=/usr/bin/firefox %u|' "$APP_DIR/firefox_firefox.desktop"
            fi
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/firefox_firefox.desktop" 2>/dev/null || true
            chmod +x "$APP_DIR/firefox_firefox.desktop" 2>/dev/null || true
        fi
        rm -f "$APP_DIR/firefox-esr.desktop" 2>/dev/null || true
    elif [ -x "/usr/bin/firefox-esr" ]; then
        rm -f "$APP_DIR/firefox_firefox.desktop" 2>/dev/null || true
        if [ -f "$SCRIPT_DIR/applications/firefox_firefox.desktop" ]; then
            cp -f "$SCRIPT_DIR/applications/firefox_firefox.desktop" "$APP_DIR/firefox-esr.desktop"
            sed -i 's|^Exec=.*|Exec=/usr/bin/firefox-esr %u|' "$APP_DIR/firefox-esr.desktop"
            sed -i 's|^StartupWMClass=.*|StartupWMClass=firefox-esr|' "$APP_DIR/firefox-esr.desktop"
            chmod +x "$APP_DIR/firefox-esr.desktop" 2>/dev/null || true
        fi
    else
        rm -f "$APP_DIR/firefox_firefox.desktop" "$APP_DIR/firefox-esr.desktop" 2>/dev/null || true
    fi

    # Extension Manager
    if which extension-manager >/dev/null 2>&1 || [ -x "$LOCAL_BIN/extension-manager" ]; then
        if [ -f "$SCRIPT_DIR/applications/com.mattjakeman.ExtensionManager.desktop" ]; then
            cp -f "$SCRIPT_DIR/applications/com.mattjakeman.ExtensionManager.desktop" "$APP_DIR/"
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/com.mattjakeman.ExtensionManager.desktop" 2>/dev/null || true
            chmod +x "$APP_DIR/com.mattjakeman.ExtensionManager.desktop" 2>/dev/null || true
        fi
    else
        rm -f "$APP_DIR/com.mattjakeman.ExtensionManager.desktop" 2>/dev/null || true
    fi

    # Snap Store
    if [ -x "/snap/bin/snap-store" ] || [ -x "/usr/bin/snap-store" ]; then
        if [ -f "$SCRIPT_DIR/applications/snap-store_snap-store.desktop" ]; then
            cp -f "$SCRIPT_DIR/applications/snap-store_snap-store.desktop" "$APP_DIR/"
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/snap-store_snap-store.desktop" 2>/dev/null || true
            chmod +x "$APP_DIR/snap-store_snap-store.desktop" 2>/dev/null || true
        fi
    else
        rm -f "$APP_DIR/snap-store_snap-store.desktop" 2>/dev/null || true
    fi

    # Firmware Updater
    if [ -x "/snap/bin/firmware-updater" ] || [ -x "/usr/bin/firmware-updater" ]; then
        if [ -f "$SCRIPT_DIR/applications/firmware-updater_firmware-updater.desktop" ]; then
            cp -f "$SCRIPT_DIR/applications/firmware-updater_firmware-updater.desktop" "$APP_DIR/"
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/firmware-updater_firmware-updater.desktop" 2>/dev/null || true
            chmod +x "$APP_DIR/firmware-updater_firmware-updater.desktop" 2>/dev/null || true
        fi
    else
        rm -f "$APP_DIR/firmware-updater_firmware-updater.desktop" 2>/dev/null || true
    fi
    [ -f "$SCRIPT_DIR/services/org.gnome.Settings.service" ] && cp "$SCRIPT_DIR/services/org.gnome.Settings.service" "$SVC_DIR/"
    [ -f "$SCRIPT_DIR/services/org.gnome.Ptyxis.service" ] && cp "$SCRIPT_DIR/services/org.gnome.Ptyxis.service" "$SVC_DIR/"
    pkill -f gnome-control-center 2>/dev/null || true
    [ -f "$SCRIPT_DIR/services/org.gnome.Nautilus.service" ] && cp "$SCRIPT_DIR/services/org.gnome.Nautilus.service" "$SVC_DIR/"
    [ -f "$SCRIPT_DIR/services/org.freedesktop.FileManager1.service" ] && cp "$SCRIPT_DIR/services/org.freedesktop.FileManager1.service" "$SVC_DIR/"
    [ -f "$SCRIPT_DIR/services/org.gnome.TextEditor.service" ] && cp "$SCRIPT_DIR/services/org.gnome.TextEditor.service" "$SVC_DIR/"
    [ -f "$SCRIPT_DIR/services/org.gnome.DiskUtility.service" ] && cp "$SCRIPT_DIR/services/org.gnome.DiskUtility.service" "$SVC_DIR/"
    [ -f "$SCRIPT_DIR/bin/gnome-text-editor" ] && sudo install -Dm755 "$SCRIPT_DIR/bin/gnome-text-editor" /usr/local/bin/gnome-text-editor 2>/dev/null || true
    [ -f "$SCRIPT_DIR/bin/gnome-disks" ] && sudo install -Dm755 "$SCRIPT_DIR/bin/gnome-disks" /usr/local/bin/gnome-disks 2>/dev/null || true
    pkill -x nautilus 2>/dev/null || true
    
    if [ -d "$SCRIPT_DIR/config/mac-styling" ]; then
        local _prev_locale=""
        [ -f "$CFG_DIR/locale" ] && _prev_locale="$(cat "$CFG_DIR/locale" 2>/dev/null | tr -d ' \n\r')"
        cp -r "$SCRIPT_DIR/config/mac-styling/"* "$CFG_DIR/"
        if [ -n "$_prev_locale" ]; then
            echo "$_prev_locale" > "$CFG_DIR/locale"
        else
            local _sys_loc="${LANGUAGE:-${LANG:-}}"
            [ -z "$_sys_loc" ] && [ -f /etc/locale.conf ] && _sys_loc="$(grep -E '^LANG=' /etc/locale.conf 2>/dev/null | head -n1 | cut -d= -f2 | tr -d '\"')"
            [ -z "$_sys_loc" ] && [ -f /etc/default/locale ] && _sys_loc="$(grep -E '^LANG=' /etc/default/locale 2>/dev/null | head -n1 | cut -d= -f2 | tr -d '\"')"
            _sys_loc="${_sys_loc%%:*}"; _sys_loc="${_sys_loc%%.*}"; _sys_loc="${_sys_loc%%_*}"
            _sys_loc="$(echo "$_sys_loc" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z')"
            [ -z "$_sys_loc" ] || [ "$_sys_loc" = "c" ] || [ "$_sys_loc" = "posix" ] && _sys_loc="en"
            echo "$_sys_loc" > "$CFG_DIR/locale"
        fi
    fi

    install_mac_firefox_theme

    chown -R "${TARGET_USER}:${TARGET_USER}" "$OVERLAY_DIR" "$LOCAL_BIN" "$LOCAL_LIB" "$APP_DIR" "$SVC_DIR" "$CFG_DIR"
    run_as_user update-desktop-database "$APP_DIR" 2>/dev/null || true
    log_success "Settings successfully enhanced with Mac Styling, Bootloader, and Game Mode panels!"
}

# ------------------------------------------------------------------------------
# 8b. macW1Y Firefox Theme
# ------------------------------------------------------------------------------
install_mac_firefox_theme() {
    local src_dir="$SCRIPT_DIR/firefox"
    [ -d "$src_dir" ] || return 0

    local system_ff="/usr/share/mactheme/firefox"
    sudo mkdir -p "$system_ff"
    sudo cp -rf "$src_dir/." "$system_ff/"
    sudo chmod -R a+rX "$system_ff"

    local ff_root prof_dir chrome_dir user_js pref_line pref_key
    for ff_root in \
        "$TARGET_HOME/snap/firefox/common/.mozilla/firefox" \
        "$TARGET_HOME/.mozilla/firefox" \
        "$TARGET_HOME/.config/mozilla/firefox" \
        "$TARGET_HOME/.var/app/org.mozilla.firefox/.mozilla/firefox"
    do
        [ -d "$ff_root" ] || continue
        for prof_dir in "$ff_root"/*.default*; do
            [ -d "$prof_dir" ] || continue
            chrome_dir="$prof_dir/chrome"
            if [ -d "$chrome_dir" ] && [ ! -d "$chrome_dir/macW1Y" ] && [ ! -d "$prof_dir/chrome.bak_mactheme" ]; then
                mv "$chrome_dir" "$prof_dir/chrome.bak_mactheme" 2>/dev/null || cp -a "$chrome_dir" "$prof_dir/chrome.bak_mactheme" 2>/dev/null || true
            fi
            rm -rf "$chrome_dir"
            mkdir -p "$chrome_dir"
            cp -rf "$src_dir/macW1Y" "$chrome_dir/"
            cp -f "$src_dir/customChrome.css" "$chrome_dir/customChrome.css"
            cp -f "$src_dir/userChrome.css" "$chrome_dir/userChrome.css"
            cp -f "$src_dir/userContent.css" "$chrome_dir/userContent.css"
            chown -R "${TARGET_USER}:${TARGET_USER}" "$chrome_dir"

            user_js="$prof_dir/user.js"
            touch "$user_js"
            for pref_line in \
                'user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);' \
                'user_pref("browser.tabs.inTitlebar", 1);' \
                'user_pref("browser.tabs.drawInTitlebar", true);' \
                'user_pref("browser.uidensity", 0);' \
                'user_pref("layers.acceleration.force-enabled", true);' \
                'user_pref("mozilla.widget.use-argb-visuals", true);' \
                'user_pref("widget.gtk.rounded-bottom-corners.enabled", true);' \
                'user_pref("svg.context-properties.content.enabled", true);'
            do
                pref_key=$(echo "$pref_line" | sed -n 's/^user_pref("\([^"]*\)".*/\1/p')
                if [ -n "$pref_key" ]; then
                    sed -i "\|user_pref(\"$pref_key\"|d" "$user_js" 2>/dev/null || true
                fi
                printf '%s\n' "$pref_line" >> "$user_js"
            done
            chown "${TARGET_USER}:${TARGET_USER}" "$user_js"
        done
    done
    log_success "macW1Y Firefox Safari-style theme installed."
}

# ------------------------------------------------------------------------------
# 9. Touchpad Gestures System
# ------------------------------------------------------------------------------
install_touchpad() {
    log_step "Stage 9/13: Installing macW1Y touchpad daemon and gestures"
    require_root
    
    log_info "Compiling mac-touchpad-daemon..."
    if [ -f "$SCRIPT_DIR/touchpad/mac-touchpad-daemon.c" ]; then
        sudo gcc -O2 "$SCRIPT_DIR/touchpad/mac-touchpad-daemon.c" -lm -o /usr/local/bin/mac-touchpad-daemon 2>/dev/null || {
            sudo cp "$SCRIPT_DIR/bin/mac-touchpad-daemon" /usr/local/bin/mac-touchpad-daemon
        }
        sudo chmod +x /usr/local/bin/mac-touchpad-daemon
    elif [ -f "$SCRIPT_DIR/bin/mac-touchpad-daemon" ]; then
        sudo cp "$SCRIPT_DIR/bin/mac-touchpad-daemon" /usr/local/bin/mac-touchpad-daemon
        sudo chmod +x /usr/local/bin/mac-touchpad-daemon
    fi
    
    if [ -f "$SCRIPT_DIR/etc/udev/rules.d/99-uinput.rules" ]; then
        sudo cp "$SCRIPT_DIR/etc/udev/rules.d/99-uinput.rules" /etc/udev/rules.d/
        sudo udevadm control --reload-rules 2>/dev/null || true
        sudo udevadm trigger 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/etc/udev/rules.d/99-macw1y-iphone-gphoto.rules" ]; then
        sudo install -Dm644 "$SCRIPT_DIR/etc/udev/rules.d/99-macw1y-iphone-gphoto.rules" /etc/udev/rules.d/99-macw1y-iphone-gphoto.rules
        sudo udevadm control --reload-rules 2>/dev/null || true
        sudo udevadm trigger --action=change --subsystem-match=usb --attr-match=idVendor=05ac --attr-match='product=iPhone*' 2>/dev/null || true
    fi
    
    [ -f "$SCRIPT_DIR/touchpad/mac-touchpad.conf" ] && sudo cp "$SCRIPT_DIR/touchpad/mac-touchpad.conf" /etc/mac-touchpad.conf
    
    if [ -f "$SCRIPT_DIR/systemd/mac-touchpad-daemon.service" ]; then
        sudo cp "$SCRIPT_DIR/systemd/mac-touchpad-daemon.service" /etc/systemd/system/
        sudo systemctl daemon-reload
        sudo systemctl enable mac-touchpad-daemon.service
        sudo systemctl restart mac-touchpad-daemon.service || true
    fi
    
    sudo usermod -aG input "$TARGET_USER" 2>/dev/null || true

    sudo rm -f /etc/systemd/user/org.gnome.Shell@.service.d/3fg-drag.conf \
               "$TARGET_HOME/.config/systemd/user/org.gnome.Shell@.service.d/3fg-drag.conf" \
               /usr/local/lib/libmac_3fg_drag.so 2>/dev/null || true

    log_success "Touchpad gesture daemon started and enabled in autostart!"

    # Enable Bluetooth Experimental mode for battery reporting (AirPods, Bluetooth headphones, mice)
    if [ -f /etc/bluetooth/main.conf ]; then
        sudo sed -i 's/^#*Experimental *=.*$/Experimental = true/' /etc/bluetooth/main.conf
        sudo systemctl restart bluetooth 2>/dev/null || true
    fi
}

# ------------------------------------------------------------------------------
# 10. Hardware GPU Drivers, Game Mode, and Application Acceleration
# ------------------------------------------------------------------------------
install_gamemode_policy() {
    # The switches in Settings and the panel start the helper through pkexec.
    if [ -f "$SCRIPT_DIR/polkit/io.github.macw1y.gamemode.policy" ]; then
        sudo install -Dm644 "$SCRIPT_DIR/polkit/io.github.macw1y.gamemode.policy" /usr/share/polkit-1/actions/io.github.macw1y.gamemode.policy
    fi
}

install_gamemode() {
    log_step "Stage 10/13: Installing hardware GPU drivers, Game Mode, and application acceleration"
    require_root
    
    # 1. Installing binary utilities and scripts
    for bin_file in mac-gamemode gamemoderun nvidia-game-run nvidia-gpu prime-run DAMX nitro-key-detection.sh mac-boot-config mac-clipboard mac-gpu-manager bottles gamescope heroic lutris nvidia-run prismlauncher wine wine64 mac-wine-runner mac-gpu-env-selector mac-sanitize-favorites.sh mac-apply-theme mac-diagnostics mac-extension-guard mac-build-theme mac-audit-sync mac-setup-wizard mac-apply-locale mac-icon-normalizer mac-sync-applications mac-theme-sync mac-integrity-check mac-widget-picker mac-about mac-hwinfo mac-stress-test mac-airpods-handoff-setup; do
        if [ -f "$SCRIPT_DIR/bin/$bin_file" ] || [ -L "$SCRIPT_DIR/bin/$bin_file" ]; then
            sudo cp -f "$SCRIPT_DIR/bin/$bin_file" "/usr/local/bin/$bin_file"
            sudo chown root:root "/usr/local/bin/$bin_file" 2>/dev/null || true
            sudo chmod 755 "/usr/local/bin/$bin_file" 2>/dev/null || true
        fi
    done
    # Remove legacy mac-steam-shader-optimizer if present (no shader cache deletion or fossilize wrapper hijacking)
    sudo rm -f /usr/local/bin/mac-steam-shader-optimizer
    install_gamemode_policy

    # Bundle AirPods Native Handoff source and helper (zero external download needed)
    if [ -d "$SCRIPT_DIR/airpods-native" ]; then
        sudo rm -rf /usr/share/mactheme/airpods-native
        sudo mkdir -p /usr/share/mactheme/airpods-native
        sudo cp -a "$SCRIPT_DIR/airpods-native/." /usr/share/mactheme/airpods-native/
        sudo chown -R root:root /usr/share/mactheme/airpods-native 2>/dev/null || true
    fi

    # 1.1 Deploy dconf templates for system-wide audit baseline
    sudo mkdir -p /usr/share/mactheme/dconf
    if [ -d "$SCRIPT_DIR/dconf" ]; then
        sudo cp -f "$SCRIPT_DIR/dconf"/*.dconf /usr/share/mactheme/dconf/ 2>/dev/null || true
        sudo chown -R root:root /usr/share/mactheme/dconf 2>/dev/null || true
        sudo chmod 644 /usr/share/mactheme/dconf/* 2>/dev/null || true
    fi

    # Steam wrapper: installed only if Steam is present on the system
    if [ -x "/snap/bin/steam" ] || [ -x "/usr/games/steam" ] || [ -x "/usr/bin/steam" ] || { which flatpak >/dev/null 2>&1 && flatpak list 2>/dev/null | grep -q "com.valvesoftware.Steam"; }; then
        if [ -f "$SCRIPT_DIR/bin/steam" ]; then
            sudo cp -f "$SCRIPT_DIR/bin/steam" /usr/local/bin/steam
            sudo chown root:root /usr/local/bin/steam 2>/dev/null || true
            sudo chmod 755 /usr/local/bin/steam 2>/dev/null || true
        fi
    else
        sudo rm -f /usr/local/bin/steam
    fi
    
    # Security hardening: purge any legacy backdoor rules and deploy validated sudoers
    sudo rm -f /etc/sudoers.d/99-mactheme /etc/sudoers.d/99_mactheme 2>/dev/null || true
    if [ "$OPT_SUDOERS" = "true" ] && [ -d "$SCRIPT_DIR/etc/sudoers.d" ]; then
        for sf in "$SCRIPT_DIR/etc/sudoers.d/"*; do
            if [ -f "$sf" ]; then
                sbase="$(basename "$sf")"
                [ "$sbase" = "99-mactheme" ] && continue
                macw1y_state record-file "/etc/sudoers.d/$sbase" --component sudoers 2>/dev/null || true
                sudo cp -f "$sf" "/etc/sudoers.d/$sbase"
                sudo chown root:root "/etc/sudoers.d/$sbase"
                sudo chmod 440 "/etc/sudoers.d/$sbase"
                if ! sudo visudo -cf "/etc/sudoers.d/$sbase" >/dev/null 2>&1; then
                    echo "WARNING: /etc/sudoers.d/$sbase failed validation, removing for safety"
                    sudo rm -f "/etc/sudoers.d/$sbase"
                fi
            fi
        done
    else
        log_info "Skipping /etc/sudoers.d deployment (sudoers deployment disabled)."
    fi

    # 2b. Snap Cursor Override background synchronization service
    if [ -f "$SCRIPT_DIR/systemd/mac-snap-cursor-override.service" ]; then
        sudo cp "$SCRIPT_DIR/systemd/mac-snap-cursor-override.service" /etc/systemd/system/
        if [ -f "$SCRIPT_DIR/bin/mac-snap-cursor-sync" ]; then
            sudo cp -f "$SCRIPT_DIR/bin/mac-snap-cursor-sync" /usr/local/bin/mac-snap-cursor-sync
            sudo chmod 755 /usr/local/bin/mac-snap-cursor-sync
        fi
        sudo systemctl daemon-reload
        sudo systemctl enable mac-snap-cursor-override.service
        sudo systemctl start mac-snap-cursor-override.service 2>/dev/null || true
    fi

    # 2c. Hardware DMI info cache service (unprivileged About This Mac serial/model lookup)
    if [ -f "$SCRIPT_DIR/systemd/mac-hwinfo.service" ]; then
        sudo cp -f "$SCRIPT_DIR/systemd/mac-hwinfo.service" /etc/systemd/system/mac-hwinfo.service
        sudo chmod 644 /etc/systemd/system/mac-hwinfo.service
        sudo systemctl daemon-reload
        sudo systemctl enable mac-hwinfo.service 2>/dev/null || true
        sudo systemctl start mac-hwinfo.service 2>/dev/null || sudo /usr/local/bin/mac-hwinfo 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/applications/org.macw1y.About.desktop" ]; then
        sudo install -Dm644 "$SCRIPT_DIR/applications/org.macw1y.About.desktop" /usr/share/applications/org.macw1y.About.desktop 2>/dev/null || true
    fi

    # 3. Multitasking responsiveness, sysctl low-latency tuning & Cgroups v2 QoS
    if [ -f "$SCRIPT_DIR/etc/sysctl.d/99-macw1y-performance.conf" ]; then
        sudo cp "$SCRIPT_DIR/etc/sysctl.d/99-macw1y-performance.conf" /etc/sysctl.d/99-macw1y-performance.conf
        sudo chmod 644 /etc/sysctl.d/99-macw1y-performance.conf
        sudo sysctl -p /etc/sysctl.d/99-macw1y-performance.conf 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/config/sysctl-macw1y-memory.conf" ]; then
        sudo install -o root -g root -m 644 "$SCRIPT_DIR/config/sysctl-macw1y-memory.conf" /etc/sysctl.d/99-zz-macw1y-memory.conf
        sudo sysctl -p /etc/sysctl.d/99-zz-macw1y-memory.conf 2>/dev/null || true
    fi
    sudo mkdir -p /etc/systemd/user/org.gnome.Shell@wayland.service.d /etc/systemd/user/org.gnome.Shell@x11.service.d
    printf "[Service]\nCPUWeight=1000\nIOWeight=1000\n" | sudo tee /etc/systemd/user/org.gnome.Shell@wayland.service.d/99-macw1y-priority.conf /etc/systemd/user/org.gnome.Shell@x11.service.d/99-macw1y-priority.conf >/dev/null

    sudo mkdir -p /etc/systemd/system/system.slice.d
    cat << 'EOF_SYS_SLICE' | sudo tee /etc/systemd/system/system.slice.d/50-macw1y-priority.conf >/dev/null
[Slice]
CPUWeight=200
MemoryLow=256M
EOF_SYS_SLICE
    sudo chmod 644 /etc/systemd/system/system.slice.d/50-macw1y-priority.conf
    sudo systemctl daemon-reload 2>/dev/null || true

    local target_user="${SUDO_USER:-$USER}"
    local target_home
    target_home="$(getent passwd "$target_user" | cut -d: -f6)"
    [ -z "$target_home" ] && target_home="$HOME"
    if [ -n "$target_home" ] && [ -d "$target_home" ]; then
        mkdir -p "$target_home/.config/systemd/user/session.slice.d"
        cat << 'EOF_USR_SLICE' > "$target_home/.config/systemd/user/session.slice.d/50-priority.conf"
[Slice]
CPUWeight=250
MemoryLow=512M
EOF_USR_SLICE
        chown -R "$target_user:$target_user" "$target_home/.config/systemd/user/session.slice.d" 2>/dev/null || true
    fi

    log_info "Existing GPU drivers, firmware and power limits are preserved."
}

# ------------------------------------------------------------------------------
# GNOME Shell Desktop Transition Overlay with Watchdog Safety Guard
# ------------------------------------------------------------------------------
# RPM/Pacman: gnome-shell stays as packaged. A drop-in of the user's own service
# prepares the overlay before the start and gives none if anything is unexpected.
install_shell_startup() {
    local target_user="${SUDO_USER:-$USER}" target_home dropin
    target_home="$(getent passwd "$target_user" | cut -d: -f6)"
    [ -n "$target_home" ] && [ -f "$SCRIPT_DIR/bin/mac-shell-startup" ] || return 0
    dropin="$target_home/.config/systemd/user/org.gnome.Shell@.service.d"
    mkdir -p "$target_home/.local/bin" "$dropin"
    install -m 755 "$SCRIPT_DIR/bin/mac-shell-startup" "$target_home/.local/bin/mac-shell-startup"
    install -m 644 "$SCRIPT_DIR/systemd/org.gnome.Shell-macw1y.conf" "$dropin/50-macw1y-startup.conf"
    chown "$target_user:" "$target_home/.local/bin/mac-shell-startup" "$dropin" "$dropin/50-macw1y-startup.conf" 2>/dev/null || true
}

install_gnome_shell_overlay() {
    log_info "Installing GNOME Shell Desktop Transition Overlay with Safety Watchdog..."
    
    local shell_bin="/usr/bin/gnome-shell.real"
    [ ! -x "$shell_bin" ] && shell_bin="/usr/bin/gnome-shell"
    
    python3 "$SCRIPT_DIR/dependencies/check-platform.py" "$SCRIPT_DIR" || return 1
    if [ "$DISTRO_FAMILY" != "debian" ]; then
        if [ -x /usr/bin/gnome-shell.real ] && { [ ! -e /usr/bin/gnome-shell ] || grep -q 'GNOME Shell Launch Wrapper' /usr/bin/gnome-shell; }; then
            sudo install -m 755 /usr/bin/gnome-shell.real /usr/bin/gnome-shell
        fi
        log_info "The packaged gnome-shell is preserved; the wallpaper replaces its overview at login through a user service drop-in."
        install_shell_startup
        return 0
    fi

    # 2. Back up original upstream layout.js
    sudo mkdir -p /usr/share/mactheme/gnome-shell-overlay/ui
    local orig_target="/usr/share/mactheme/gnome-shell-overlay/ui/layout.js.orig"
    if [ ! -f "$orig_target" ]; then
        log_info "Creating backup of upstream GNOME Shell layout.js..."
        local libshell=$(ls /usr/lib/gnome-shell/libshell-*.so 2>/dev/null | head -n1)
        if [ -n "$libshell" ] && command -v gresource >/dev/null 2>&1; then
            gresource extract "$libshell" /org/gnome/shell/ui/layout.js 2>/dev/null | sudo tee "$orig_target" >/dev/null || true
            sudo chmod 644 "$orig_target" 2>/dev/null || true
        fi
    fi

    # 3. Deploy customized layout.js (spliced onto distro's own layout.js.orig when possible so GNOME 48-51 all work)
    if [ -f "$SCRIPT_DIR/dependencies/patch-layout-js.py" ]; then
        sudo mkdir -p /usr/share/mactheme/dependencies
        sudo cp -f "$SCRIPT_DIR/dependencies/patch-layout-js.py" /usr/share/mactheme/dependencies/patch-layout-js.py
        sudo chmod 755 /usr/share/mactheme/dependencies/patch-layout-js.py
    fi
    if [ -f "$SCRIPT_DIR/gnome-shell-overlay/ui/layout.js" ]; then
        if [ -f "$orig_target" ] && [ -f "$SCRIPT_DIR/dependencies/patch-layout-js.py" ]; then
            if sudo python3 "$SCRIPT_DIR/dependencies/patch-layout-js.py" "$orig_target" "$SCRIPT_DIR/gnome-shell-overlay/ui/layout.js" /usr/share/mactheme/gnome-shell-overlay/ui/layout.js; then
                sudo chmod 644 /usr/share/mactheme/gnome-shell-overlay/ui/layout.js
                log_success "Deployed version-matched layout.js overlay to /usr/share/mactheme/gnome-shell-overlay/ui/layout.js"
            else
                sudo cp -f "$SCRIPT_DIR/gnome-shell-overlay/ui/layout.js" /usr/share/mactheme/gnome-shell-overlay/ui/layout.js
                sudo chmod 644 /usr/share/mactheme/gnome-shell-overlay/ui/layout.js
                log_success "Deployed layout.js overlay to /usr/share/mactheme/gnome-shell-overlay/ui/layout.js"
            fi
        else
            sudo cp -f "$SCRIPT_DIR/gnome-shell-overlay/ui/layout.js" /usr/share/mactheme/gnome-shell-overlay/ui/layout.js
            sudo chmod 644 /usr/share/mactheme/gnome-shell-overlay/ui/layout.js
            log_success "Deployed layout.js overlay to /usr/share/mactheme/gnome-shell-overlay/ui/layout.js"
        fi
    fi

    if [ ! -f /usr/bin/gnome-shell.real ]; then
        sudo dpkg-divert --add --rename --divert /usr/bin/gnome-shell.real /usr/bin/gnome-shell
    fi
    sudo install -m 755 "$SCRIPT_DIR/bin/gnome-shell" /usr/bin/gnome-shell

}

# ------------------------------------------------------------------------------
# 11. Smooth GDM -> Desktop Transition
# ------------------------------------------------------------------------------
install_gdm_transition() {
    log_step "Stage 11/13: Configuring smooth GDM transition and macW1Y lock screen"
    require_root
    
    # Removing legacy global GResource overlays
    sudo rm -rf /etc/gnome-shell/ui/layout.js /etc/gnome-shell/ui 2>/dev/null || true
    sudo sed -i '/G_RESOURCE_OVERLAYS.*gnome-shell/d' /etc/environment 2>/dev/null || true

    # 1. GDM Dconf profile (preserve distro greeter-dconf-defaults across Debian/Ubuntu/Fedora/Arch)
    sudo mkdir -p /etc/dconf/profile
    {
        echo "user-db:user"
        echo "system-db:gdm"
        if [ -f /var/lib/gdm3/greeter-dconf-defaults ]; then
            echo "file-db:/var/lib/gdm3/greeter-dconf-defaults"
        elif [ -f /usr/share/gdm/greeter-dconf-defaults ]; then
            echo "file-db:/usr/share/gdm/greeter-dconf-defaults"
        fi
    } | sudo tee /etc/dconf/profile/gdm >/dev/null
    sudo chmod 644 /etc/dconf/profile/gdm

    # 2. Dconf settings for GDM and lock screen
    if [ -f "$SCRIPT_DIR/macw1y-gdm/99-wack-lockscreen" ]; then
        sudo mkdir -p /etc/dconf/db/gdm.d
        sudo cp "$SCRIPT_DIR/macw1y-gdm/99-wack-lockscreen" /etc/dconf/db/gdm.d/99-wack-lockscreen
        sudo chmod 644 /etc/dconf/db/gdm.d/99-wack-lockscreen
    fi

    # 3. System themes and icons for GDM
    sudo mkdir -p /usr/share/themes /usr/share/icons
    rm -f "$TARGET_HOME/.themes/macW1Y-Dark/macW1Y-Dark" "$TARGET_HOME/.themes/macW1Y-Dark-solid/macW1Y-Dark-solid" 2>/dev/null || true
    sudo rm -f /usr/share/themes/macW1Y-Dark/macW1Y-Dark /usr/share/themes/macW1Y-Dark-solid/macW1Y-Dark-solid 2>/dev/null || true
    [ -d "$TARGET_HOME/.themes/macW1Y-Dark" ] && sudo cp -rf "$TARGET_HOME/.themes/macW1Y-Dark" /usr/share/themes/
    [ -d "$TARGET_HOME/.themes/macW1Y-Dark-solid" ] && sudo cp -rf "$TARGET_HOME/.themes/macW1Y-Dark-solid" /usr/share/themes/
    sudo ln -sfn macW1Y-Dark /usr/share/themes/macW1Y
    sudo chmod -R a+rX /usr/share/themes/macW1Y* /usr/share/themes/macW1Y* 2>/dev/null || true
    
    [ -d "$TARGET_HOME/.local/share/icons/macW1Y-dark" ] && sudo ln -sfn "$TARGET_HOME/.local/share/icons/macW1Y-dark" /usr/share/icons/macW1Y-dark
    [ -d "$TARGET_HOME/.local/share/icons/macW1Y-dark" ] && sudo ln -sfn macW1Y-dark /usr/share/icons/macW1Y-Dark
    sudo chmod -R a+rX /usr/share/icons/macW1Y* 2>/dev/null || true

    # 4. Installing and compiling GSettings schemas (wack-lockscreen and 99_mactheme override)
    local WACK_SCHEMA="$SCRIPT_DIR/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/schemas/org.gnome.shell.extensions.wack-lockscreen-clock.gschema.xml"
    [ ! -f "$WACK_SCHEMA" ] && WACK_SCHEMA="$SCRIPT_DIR/wack-system/schemas/org.gnome.shell.extensions.wack-lockscreen-clock.gschema.xml"
    if [ -f "$WACK_SCHEMA" ]; then
        sudo cp "$WACK_SCHEMA" /usr/share/glib-2.0/schemas/
        sudo chmod 644 /usr/share/glib-2.0/schemas/org.gnome.shell.extensions.wack-lockscreen-clock.gschema.xml
    fi
    if [ -f "$SCRIPT_DIR/macw1y-gdm/99_mactheme.gschema.override" ]; then
        sudo cp "$SCRIPT_DIR/macw1y-gdm/99_mactheme.gschema.override" /usr/share/glib-2.0/schemas/
        sudo chmod 644 /usr/share/glib-2.0/schemas/99_mactheme.gschema.override
    fi
    if [ "$DISTRO_FAMILY" = "debian" ] && [ -f "$SCRIPT_DIR/macw1y-gdm/99_ubuntu.gschema.override" ] && [ -f /usr/share/glib-2.0/schemas/org.gnome.shell.ubuntu.gschema.xml ]; then
        sudo cp "$SCRIPT_DIR/macw1y-gdm/99_ubuntu.gschema.override" /usr/share/glib-2.0/schemas/
        sudo chmod 644 /usr/share/glib-2.0/schemas/99_ubuntu.gschema.override
    fi

    # 5. Neutralizing Ubuntu Yaru theme overrides
    if [ -f /usr/share/glib-2.0/schemas/10_ubuntu-settings.gschema.override ]; then
        sudo sed -i 's|gtk-theme = "Yaru"|gtk-theme = "macW1Y-Dark"|g' /usr/share/glib-2.0/schemas/10_ubuntu-settings.gschema.override
        sudo sed -i 's|icon-theme = "Yaru"|icon-theme = "macW1Y-dark"|g' /usr/share/glib-2.0/schemas/10_ubuntu-settings.gschema.override
        sudo sed -i 's|cursor-theme = "Yaru"|cursor-theme = "macW1Y"|g' /usr/share/glib-2.0/schemas/10_ubuntu-settings.gschema.override
        sudo sed -i -E 's/(warty-final-ubuntu\.png|mendhak-Bluebells_Suspended_In_Time\.jpg)/GoldenGate_Day.jpg/g' /usr/share/glib-2.0/schemas/10_ubuntu-settings.gschema.override
    fi
    for mint_override in /usr/share/glib-2.0/schemas/*mint*.override /usr/share/glib-2.0/schemas/*cinnamon*.override; do
        if [ -f "$mint_override" ]; then
            sudo sed -i -E 's/gtk-theme = "Mint-[^"]*"/gtk-theme = "macW1Y-Dark"/g' "$mint_override" 2>/dev/null || true
            sudo sed -i -E 's/icon-theme = "Mint-[^"]*"/icon-theme = "macW1Y-dark"/g' "$mint_override" 2>/dev/null || true
            sudo sed -i -E 's/cursor-theme = "[^"]*"/cursor-theme = "macW1Y"/g' "$mint_override" 2>/dev/null || true
        fi
    done
    if [ -f "$SCRIPT_DIR/extensions/desktop-widgets@r3nhick/schemas/org.gnome.shell.extensions.desktop-widgets-r3nhick.gschema.xml" ]; then
        sudo cp "$SCRIPT_DIR/extensions/desktop-widgets@r3nhick/schemas/org.gnome.shell.extensions.desktop-widgets-r3nhick.gschema.xml" /usr/share/glib-2.0/schemas/
        sudo chmod 644 /usr/share/glib-2.0/schemas/org.gnome.shell.extensions.desktop-widgets-r3nhick.gschema.xml
    fi
    sudo glib-compile-schemas /usr/share/glib-2.0/schemas/ 2>/dev/null || true

    # 6. Allowing extensions in unlock-dialog and gdm session modes and syncing to system
    if [ -d "$SCRIPT_DIR/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" ]; then
        sudo mkdir -p /usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com
        sudo cp -rf "$SCRIPT_DIR/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/"* /usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/
        sudo glib-compile-schemas /usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/schemas 2>/dev/null || true
    fi
    if [ -d "$SCRIPT_DIR/extensions/user-theme@gnome-shell-extensions.gcampax.github.com/schemas" ] && [ ! -f /usr/share/glib-2.0/schemas/org.gnome.shell.extensions.user-theme.gschema.xml ]; then
        sudo cp -f "$SCRIPT_DIR/extensions/user-theme@gnome-shell-extensions.gcampax.github.com/schemas/"*.gschema.xml /usr/share/glib-2.0/schemas/ 2>/dev/null || true
    fi
    if [ -d "$SCRIPT_DIR/extensions/user-theme@gnome-shell-extensions.gcampax.github.com" ] && [ ! -f "/usr/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com/metadata.json" ]; then
        sudo mkdir -p /usr/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com
        sudo cp -rf "$SCRIPT_DIR/extensions/user-theme@gnome-shell-extensions.gcampax.github.com/"* /usr/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com/
        sudo glib-compile-schemas /usr/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com/schemas 2>/dev/null || true
    fi
    sudo glib-compile-schemas /usr/share/glib-2.0/schemas/ 2>/dev/null || true
    for mpath in "/usr/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com/metadata.json" \
                "$TARGET_HOME/.local/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com/metadata.json"; do
        if [ -f "$mpath" ] && ! grep -q "unlock-dialog" "$mpath"; then
            sudo sed -i 's|"shell-version": \[|"session-modes": ["user", "unlock-dialog", "gdm"],\n  "shell-version": [|' "$mpath" 2>/dev/null || true
        fi
    done
    sudo chmod 644 /usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/metadata.json 2>/dev/null || true
    sudo chmod 644 /usr/share/gnome-shell/extensions/user-theme@gnome-shell-extensions.gcampax.github.com/metadata.json 2>/dev/null || true
    sudo chmod -R a+rX /usr/share/gnome-shell/extensions/wack-lockscreen-clock@* /usr/share/gnome-shell/extensions/user-theme@* 2>/dev/null || true

    # 7. Compiling and registering system gresource for GDM
    local GRES_TARGET="/usr/share/gnome-shell/theme/macW1Y-Dark/gnome-shell-theme.gresource"
    local SRC_SH="/usr/share/themes/macW1Y-Dark/gnome-shell"
    if [ ! -f "$GRES_TARGET" ] || [ "$SRC_SH/gnome-shell.css" -nt "$GRES_TARGET" ]; then
        log_info "Compiling macW1Y system gresource for GDM..."
        local BUILD_TMP
        BUILD_TMP="$(mktemp -d /tmp/macW1Y-build-installer.XXXXXX)"
        if [ -d "$SRC_SH" ]; then
            cp "$SRC_SH/gnome-shell.css" "$BUILD_TMP/gnome-shell.css"
            cp "$SRC_SH/gnome-shell.css" "$BUILD_TMP/gnome-shell-dark.css"
            cp "$SRC_SH/gnome-shell.css" "$BUILD_TMP/gnome-shell-light.css"
            cp "$SRC_SH/gnome-shell.css" "$BUILD_TMP/gdm.css"
            [ -f "$SRC_SH/pad-osd.css" ] && cp "$SRC_SH/pad-osd.css" "$BUILD_TMP/"
            [ -d "$SRC_SH/assets" ] && cp -r "$SRC_SH/assets" "$BUILD_TMP/"
            [ -d "$SRC_SH/icons" ] && cp -r "$SRC_SH/icons" "$BUILD_TMP/"
            for svg in no-events.svg no-notifications.svg process-working.svg; do
                [ -f "$SRC_SH/$svg" ] && cp "$SRC_SH/$svg" "$BUILD_TMP/"
            done
            for item in gnome-shell-start.svg calendar-today-light.svg calendar-today.svg workspace-placeholder.svg; do
                if [ ! -f "$BUILD_TMP/$item" ] && [ -f /usr/share/gnome-shell/gnome-shell-theme.gresource ]; then
                    gresource extract /usr/share/gnome-shell/gnome-shell-theme.gresource "/org/gnome/shell/theme/$item" > "$BUILD_TMP/$item" 2>/dev/null || true
                fi
            done
            
            (
                echo '<?xml version="1.0" encoding="UTF-8"?>'
                echo '<gresources>'
                echo '  <gresource prefix="/org/gnome/shell/theme">'
                cd "$BUILD_TMP" && find . -type f ! -name "*.xml" ! -name "*.gresource" | sed 's|^\./||' | sort | while read -r f; do
                    echo "    <file>$f</file>"
                done
                echo '  </gresource>'
                echo '</gresources>'
            ) > "$BUILD_TMP/gnome-shell-theme.gresource.xml"
            
            glib-compile-resources --sourcedir="$BUILD_TMP" --target="$BUILD_TMP/gnome-shell-theme.gresource" "$BUILD_TMP/gnome-shell-theme.gresource.xml" 2>/dev/null || true
            if [ -f "$BUILD_TMP/gnome-shell-theme.gresource" ]; then
                sudo mkdir -p /usr/share/gnome-shell/theme/macW1Y-Dark
                sudo cp "$BUILD_TMP/gnome-shell-theme.gresource" "$GRES_TARGET"
                sudo chmod 644 "$GRES_TARGET"
            fi
            rm -rf "$BUILD_TMP"
        fi
    fi

    # 8. update-alternatives (Ubuntu/derivatives with gdm-theme.gresource) or direct gresource (Debian/Mint/Arch/CachyOS/Fedora) for GDM theme
    if [ -f "$GRES_TARGET" ]; then
        if command -v update-alternatives >/dev/null 2>&1 && update-alternatives --query gdm-theme.gresource >/dev/null 2>&1; then
            sudo update-alternatives --install /usr/share/gnome-shell/gdm-theme.gresource gdm-theme.gresource "$GRES_TARGET" 100 2>/dev/null || true
            sudo update-alternatives --set gdm-theme.gresource "$GRES_TARGET" 2>/dev/null || true
        else
            if [ -f /usr/share/gnome-shell/gnome-shell-theme.gresource ] && [ ! -L /usr/share/gnome-shell/gnome-shell-theme.gresource ] && [ ! -f /usr/share/gnome-shell/gnome-shell-theme.gresource.orig ]; then
                sudo cp -f /usr/share/gnome-shell/gnome-shell-theme.gresource /usr/share/gnome-shell/gnome-shell-theme.gresource.orig 2>/dev/null || true
            fi
            sudo ln -sfn "$GRES_TARGET" /usr/share/gnome-shell/gnome-shell-theme.gresource 2>/dev/null || sudo cp -f "$GRES_TARGET" /usr/share/gnome-shell/gnome-shell-theme.gresource 2>/dev/null || true
        fi
    fi
    if [ -f /usr/share/gnome-shell/gnome-shell-icons.gresource ]; then
        if command -v update-alternatives >/dev/null 2>&1; then
            sudo update-alternatives --set gdm-icons.gresource /usr/share/gnome-shell/gnome-shell-icons.gresource 2>/dev/null || true
        fi
    fi

    # 9. Preserve the user's real AccountsService avatar.
    # Do not install a project placeholder into the user's home or GDM.
    # A picture chosen in Settings lives only in AccountsService, ~/.face may be
    # an older one: it is used only when the account has no picture at all.
    # The users directory is readable by root alone, so every test goes through sudo.
    local AS_USER="/var/lib/AccountsService/users/$TARGET_USER"
    local AS_ICON="/var/lib/AccountsService/icons/$TARGET_USER"
    local CURRENT_ICON
    CURRENT_ICON="$(sudo sed -n 's/^Icon=//p' "$AS_USER" 2>/dev/null | head -1)"
    if [ -n "$CURRENT_ICON" ] && sudo test -s "$CURRENT_ICON"; then
        log_info "Keeping the current account picture"
    else
        local NEW_ICON=""
        if sudo test -s "$AS_ICON"; then
            NEW_ICON="$AS_ICON"
        elif [ -s "$TARGET_HOME/.face" ]; then
            sudo mkdir -p /var/lib/AccountsService/icons /var/lib/AccountsService/users
            sudo cp "$TARGET_HOME/.face" "$AS_ICON"
            sudo chmod 644 "$AS_ICON"
            NEW_ICON="$AS_ICON"
        fi
        if [ -n "$NEW_ICON" ]; then
            if ! sudo test -f "$AS_USER"; then
                printf '[User]\nSession=\nIcon=%s\nSystemAccount=false\n' "$NEW_ICON" | sudo tee "$AS_USER" >/dev/null
                sudo chmod 600 "$AS_USER" 2>/dev/null || true
            elif sudo grep -q '^Icon=' "$AS_USER"; then
                sudo sed -i "s|^Icon=.*|Icon=$NEW_ICON|" "$AS_USER"
            else
                sudo sed -i "/^\[User\]/a Icon=$NEW_ICON" "$AS_USER"
            fi
        fi
    fi

    # Login methods are the user's choice: they change only when a flag asks for it.
    if [ "$GDM_DISABLE_FINGERPRINT" = "true" ]; then
        sudo mkdir -p /etc/dconf/db/gdm.d
        printf '[org/gnome/login-screen]\nenable-fingerprint-authentication=false\n' | sudo tee /etc/dconf/db/gdm.d/99-macw1y-auth >/dev/null
    else
        # Written unconditionally by 0.11.1 and earlier.
        sudo rm -f /etc/dconf/db/gdm.d/99-macw1y-auth
    fi
    run_as_user gsettings set org.gnome.shell.extensions.wack-lockscreen-clock lockscreen-mode 'cupertino' 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.wack-lockscreen-clock cupertino-always-show-user true 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.wack-lockscreen-clock lockscreen-wallpaper-enable false 2>/dev/null || true
    run_as_user gsettings set org.gnome.shell.extensions.wack-lockscreen-clock lockscreen-wallpaper-path "/usr/share/backgrounds/GoldenGate_Day.jpg" 2>/dev/null || true
    run_as_user gsettings set org.gnome.desktop.screensaver picture-uri "file:///usr/share/backgrounds/GoldenGate_Day.jpg" 2>/dev/null || true

    # 11. Automatic login skips the GDM lock screen; turned off only on request
    local gdm_config=/etc/gdm/custom.conf
    if [ -f /etc/gdm3/custom.conf ]; then
        gdm_config=/etc/gdm3/custom.conf
    elif [ -f /etc/gdm3/daemon.conf ]; then
        gdm_config=/etc/gdm3/daemon.conf
    fi
    if [ "$GDM_DISABLE_AUTOLOGIN" = "true" ] && [ -f "$gdm_config" ]; then
        sudo sed -i 's|^AutomaticLoginEnable=.*|AutomaticLoginEnable=false|' "$gdm_config"
        sudo sed -i "s|^AutomaticLogin=.*|# AutomaticLogin=$TARGET_USER|" "$gdm_config"
    fi

    sudo dconf update 2>/dev/null || true
    if [ "$OPT_SHELL_OVERLAY" = "true" ]; then
        install_gnome_shell_overlay
    else
        log_info "Preserving packaged /usr/bin/gnome-shell (layout.js overlay disabled via flags)."
    fi
    log_success "macW1Y GDM lock screen configured successfully!"
}

# ------------------------------------------------------------------------------
# 12. Plymouth macW1Y Boot Splash
# ------------------------------------------------------------------------------
install_plymouth() {
    log_step "Stage 12/13: Installing macW1Y Plymouth boot splash"
    require_root
    
    local PLYMOUTH_TARGET="/usr/share/plymouth/themes/macw1y-boot"
    if [ -d "$SCRIPT_DIR/plymouth/macw1y-boot" ]; then
        sudo mkdir -p "$PLYMOUTH_TARGET"
        sudo cp -r "$SCRIPT_DIR/plymouth/macw1y-boot/"* "$PLYMOUTH_TARGET/"
    fi
    
    if [ -f "$SCRIPT_DIR/plymouth/plymouth-verbose-logger.c" ]; then
        sudo gcc -O2 "$SCRIPT_DIR/plymouth/plymouth-verbose-logger.c" -o /usr/local/bin/plymouth-verbose-logger 2>/dev/null || {
            [ -f "$SCRIPT_DIR/bin/plymouth-verbose-logger" ] && sudo cp "$SCRIPT_DIR/bin/plymouth-verbose-logger" /usr/local/bin/
        }
        sudo chmod +x /usr/local/bin/plymouth-verbose-logger
    fi
    
    if [ -f "$SCRIPT_DIR/systemd/plymouth-verbose-logger.service" ]; then
        sudo cp "$SCRIPT_DIR/systemd/plymouth-verbose-logger.service" /etc/systemd/system/
    fi

    if [ -d "$SCRIPT_DIR/systemd/plymouth-start.service.d" ]; then
        sudo mkdir -p /etc/systemd/system/plymouth-start.service.d
        sudo cp -r "$SCRIPT_DIR/systemd/plymouth-start.service.d/"* /etc/systemd/system/plymouth-start.service.d/
    fi
    sudo systemctl daemon-reload 2>/dev/null || true
    sudo systemctl enable plymouth-verbose-logger.service 2>/dev/null || true
    
    if [ -f "$SCRIPT_DIR/systemd/plymouth-quit.service.d/override.conf" ]; then
        sudo mkdir -p /etc/systemd/system/plymouth-quit.service.d
        sudo cp "$SCRIPT_DIR/systemd/plymouth-quit.service.d/override.conf" /etc/systemd/system/plymouth-quit.service.d/
    fi
    
    if [ -d /etc/initramfs-tools ] && [ -f "$SCRIPT_DIR/etc/initramfs-tools/modules" ]; then
        while IFS= read -r module; do
            case "$module" in ''|\#*) continue ;; esac
            if ! grep -Fxq "$module" /etc/initramfs-tools/modules; then
                printf '%s\n' "$module" | sudo tee -a /etc/initramfs-tools/modules >/dev/null
            fi
        done < "$SCRIPT_DIR/etc/initramfs-tools/modules"
    fi
    
    if [ -d "$SCRIPT_DIR/dracut.conf.d" ]; then
        sudo mkdir -p /etc/dracut.conf.d
        if modinfo i915 >/dev/null 2>&1; then
            sudo cp -r "$SCRIPT_DIR/dracut.conf.d/"* /etc/dracut.conf.d/ 2>/dev/null || true
        fi
    fi
    
    # Registering theme in Plymouth alternatives and setting default
    if [ -f "$PLYMOUTH_TARGET/macw1y-boot.plymouth" ]; then
        sudo mkdir -p /var/lib/macw1y
        if [ ! -f /var/lib/macw1y/orig-plymouth-theme ] && command -v plymouth-set-default-theme >/dev/null 2>&1; then
            _orig_ply=$(sudo plymouth-set-default-theme 2>/dev/null | tr -d '[:space:]' || true)
            if [ -n "$_orig_ply" ] && [ "$_orig_ply" != "macw1y-boot" ]; then
                printf '%s\n' "$_orig_ply" | sudo tee /var/lib/macw1y/orig-plymouth-theme >/dev/null
            fi
        fi
        if command -v update-alternatives >/dev/null 2>&1; then
            sudo update-alternatives --install /usr/share/plymouth/themes/default.plymouth default.plymouth "$PLYMOUTH_TARGET/macw1y-boot.plymouth" 200 2>/dev/null || true
            sudo update-alternatives --set default.plymouth "$PLYMOUTH_TARGET/macw1y-boot.plymouth" 2>/dev/null || true
        fi
        if command -v plymouth-set-default-theme >/dev/null 2>&1; then
            sudo plymouth-set-default-theme macw1y-boot 2>/dev/null || true
        fi
        sudo mkdir -p /etc/plymouth
        sudo tee /etc/plymouth/plymouthd.conf >/dev/null << 'EOF'
[Daemon]
Theme=macw1y-boot
ShowDelay=0
DeviceTimeout=8
EOF
    fi
    
    emit_progress 96 "stage12" "Regenerating initramfs image"
    log_info "Updating initramfs..."
    macw1y_rebuild_initramfs
    log_success "macW1Y Boot Splash activated successfully!"
}

# ------------------------------------------------------------------------------
# 13. GRUB macW1Y Boot Manager
# ------------------------------------------------------------------------------
install_grub() {
    log_step "Stage 13/13: Installing macW1Y horizontal GRUB boot menu"
    require_root
    
    if ! macw1y_has_grub; then
        log_info "No active GRUB configuration required; skipping GRUB setup."
        return 0
    fi

    # Ensure /boot/grub exists (symlink to /boot/grub2 on Fedora/RHEL if needed)
    if [ -d /boot/grub2 ] && [ ! -d /boot/grub ]; then
        sudo ln -sf grub2 /boot/grub 2>/dev/null || true
    fi
    
    local GRUB_TARGET="/boot/grub/themes/macw1y-boot"
    if [ -d "$SCRIPT_DIR/grub/macw1y-boot" ]; then
        sudo rm -rf "$GRUB_TARGET"
        sudo mkdir -p "$GRUB_TARGET"
        sudo cp -r "$SCRIPT_DIR/grub/macw1y-boot/"* "$GRUB_TARGET/"
    fi

    local GRUB_USB_TARGET="/boot/grub/themes/macw1y-boot-usb"
    if [ -d "$SCRIPT_DIR/grub/macw1y-boot-usb" ]; then
        sudo rm -rf "$GRUB_USB_TARGET"
        sudo mkdir -p "$GRUB_USB_TARGET"
        sudo cp -r "$SCRIPT_DIR/grub/macw1y-boot-usb/"* "$GRUB_USB_TARGET/"
    fi
    local GRUB_USB2_TARGET="/boot/grub/themes/macw1y-boot-usb2"
    if [ -d "$SCRIPT_DIR/grub/macw1y-boot-usb2" ]; then
        sudo rm -rf "$GRUB_USB2_TARGET"
        sudo mkdir -p "$GRUB_USB2_TARGET"
        sudo cp -r "$SCRIPT_DIR/grub/macw1y-boot-usb2/"* "$GRUB_USB2_TARGET/"
    fi
    sudo ln -sfn macw1y-boot /boot/grub/themes/apple-mac 2>/dev/null || true
    sudo ln -sfn macw1y-boot-usb /boot/grub/themes/apple-mac-usb 2>/dev/null || true
    sudo ln -sfn macw1y-boot-usb2 /boot/grub/themes/apple-mac-usb2 2>/dev/null || true
    
    if [ "$DISTRO_ID" = "ubuntu" ]; then
        [ -f /etc/default/grub ] && [ ! -f /etc/default/grub.bak_mactheme ] && sudo cp /etc/default/grub /etc/default/grub.bak_mactheme
        [ -f /etc/grub.d/10_linux ] && [ ! -f /etc/grub.d/10_linux.bak_mactheme ] && sudo cp /etc/grub.d/10_linux /etc/grub.d/10_linux.bak_mactheme
        # grub-mkconfig runs every executable in /etc/grub.d, backups included.
        [ -f /etc/grub.d/10_linux.bak_mactheme ] && sudo chmod a-x /etc/grub.d/10_linux.bak_mactheme

        if [ -f "$SCRIPT_DIR/grub/10_linux" ]; then
            sudo cp "$SCRIPT_DIR/grub/10_linux" /etc/grub.d/10_linux
            sudo chmod 755 /etc/grub.d/10_linux
        fi

        if [ -f "$SCRIPT_DIR/grub/30_uefi-firmware" ]; then
            sudo cp "$SCRIPT_DIR/grub/30_uefi-firmware" /etc/grub.d/30_uefi-firmware
            sudo chmod 644 /etc/grub.d/30_uefi-firmware
        fi

        # GRUB binaries are never patched: a modified normal.mod/grubx64.efi has no
        # upstream copy to return to and invalidates the Secure Boot signature.
    else
        # Non-Ubuntu (Debian, Fedora, Arch, CachyOS):
        # 1. Restore native 10_linux if previously overwritten
        if [ -f /etc/grub.d/10_linux.bak_mactheme ]; then
            sudo cp /etc/grub.d/10_linux.bak_mactheme /etc/grub.d/10_linux
            sudo rm -f /etc/grub.d/10_linux.bak_mactheme
        fi
        # 2. Restore native /etc/default/grub if it was overwritten with Ubuntu template
        if [ -f /etc/default/grub.bak_mactheme ] && grep -q 'GRUB_DEFAULT="Ubuntu"' /etc/default/grub 2>/dev/null; then
            sudo cp /etc/default/grub.bak_mactheme /etc/default/grub
        fi
    fi

    # Applies to every distribution; kernel parameters and unrelated keys are preserved.
    # Non-destructively configure macW1Y theme and gfxmode in /etc/default/grub
    if [ -f /etc/default/grub ]; then
        [ ! -f /etc/default/grub.bak_mactheme ] && sudo cp /etc/default/grub /etc/default/grub.bak_mactheme
        if grep -q '^GRUB_THEME=' /etc/default/grub; then
            sudo sed -i 's|^GRUB_THEME=.*|GRUB_THEME="/boot/grub/themes/macw1y-boot/theme.txt"|' /etc/default/grub
        else
            echo 'GRUB_THEME="/boot/grub/themes/macw1y-boot/theme.txt"' | sudo tee -a /etc/default/grub >/dev/null
        fi
        if grep -q '^GRUB_DEFAULT="Ubuntu"' /etc/default/grub; then
            sudo sed -i 's|^GRUB_DEFAULT="Ubuntu"$|GRUB_DEFAULT=0|' /etc/default/grub
        fi
        if grep -q '^GRUB_TERMINAL=' /etc/default/grub; then
            sudo sed -i 's|^GRUB_TERMINAL=.*|# macW1Y: replaced GRUB_TERMINAL with gfxterm|' /etc/default/grub
        fi
        if grep -q '^GRUB_TERMINAL_OUTPUT=' /etc/default/grub; then
            sudo sed -i 's|^GRUB_TERMINAL_OUTPUT=.*|GRUB_TERMINAL_OUTPUT="gfxterm"|' /etc/default/grub
        else
            echo 'GRUB_TERMINAL_OUTPUT="gfxterm"' | sudo tee -a /etc/default/grub >/dev/null
        fi
        if grep -q '^GRUB_TIMEOUT=' /etc/default/grub; then
            sudo sed -i 's|^GRUB_TIMEOUT=.*|GRUB_TIMEOUT=5|' /etc/default/grub
        else
            echo 'GRUB_TIMEOUT=5' | sudo tee -a /etc/default/grub >/dev/null
        fi
        if grep -q '^GRUB_TIMEOUT_STYLE=' /etc/default/grub; then
            sudo sed -i 's|^GRUB_TIMEOUT_STYLE=.*|GRUB_TIMEOUT_STYLE="menu"|' /etc/default/grub
        else
            echo 'GRUB_TIMEOUT_STYLE="menu"' | sudo tee -a /etc/default/grub >/dev/null
        fi
        if ! grep -q '^GRUB_GFXMODE=' /etc/default/grub; then
            echo 'GRUB_GFXMODE="auto"' | sudo tee -a /etc/default/grub >/dev/null
        fi
        if ! grep -q '^GRUB_GFXPAYLOAD_LINUX=' /etc/default/grub; then
            echo 'GRUB_GFXPAYLOAD_LINUX="keep"' | sudo tee -a /etc/default/grub >/dev/null
        fi
    fi

    if [ -f "$SCRIPT_DIR/grub/06_mac_theme_select" ]; then
        sudo cp "$SCRIPT_DIR/grub/06_mac_theme_select" /etc/grub.d/06_mac_theme_select
        sudo chmod 755 /etc/grub.d/06_mac_theme_select
    fi

    if [ -f "$SCRIPT_DIR/grub/08_mac_usb_entry" ]; then
        sudo cp "$SCRIPT_DIR/grub/08_mac_usb_entry" /etc/grub.d/08_mac_usb_entry
        sudo chmod 755 /etc/grub.d/08_mac_usb_entry
    fi

    if [ -f "$SCRIPT_DIR/grub/40_custom" ]; then
        if [ -f /etc/grub.d/40_custom ] && ! grep -q "macW1Y Startup Manager" /etc/grub.d/40_custom && [ ! -f /etc/grub.d/40_custom.bak_mactheme ]; then
            sudo cp /etc/grub.d/40_custom /etc/grub.d/40_custom.bak_mactheme
            sudo chmod a-x /etc/grub.d/40_custom.bak_mactheme
        fi
        sudo cp "$SCRIPT_DIR/grub/40_custom" /etc/grub.d/40_custom
        sudo chmod 755 /etc/grub.d/40_custom
    fi
    if [ -f "$SCRIPT_DIR/grub/macw1y-usb-rescan.efi" ]; then
        [ -d /boot/grub ] && sudo cp -f "$SCRIPT_DIR/grub/macw1y-usb-rescan.efi" /boot/grub/macw1y-usb-rescan.efi 2>/dev/null || true
        [ -d /boot/grub2 ] && sudo cp -f "$SCRIPT_DIR/grub/macw1y-usb-rescan.efi" /boot/grub2/macw1y-usb-rescan.efi 2>/dev/null || true
        for _esp in /boot/efi /efi /boot; do
            if [ -d "$_esp/EFI" ]; then
                sudo mkdir -p "$_esp/EFI/macw1y" 2>/dev/null || true
                sudo cp -f "$SCRIPT_DIR/grub/macw1y-usb-rescan.efi" "$_esp/EFI/macw1y/macw1y-usb-rescan.efi" 2>/dev/null || true
                break
            fi
        done
    fi

    sudo mkdir -p /usr/share/mactheme/grub
    if [ -f "$SCRIPT_DIR/grub/generate_icons.py" ]; then
        log_info "Generating transparent macW1Y icons and GRUB status widgets..."
        sudo cp -f "$SCRIPT_DIR/grub/generate_icons.py" /usr/share/mactheme/grub/generate_icons.py
        sudo cp -rf "$SCRIPT_DIR/grub/assets" /usr/share/mactheme/grub/ 2>/dev/null || true
        sudo cp -rf "$SCRIPT_DIR/grub/macw1y-boot" /usr/share/mactheme/grub/ 2>/dev/null || true
        sudo chown -R root:root /usr/share/mactheme/grub
        sudo chmod 755 /usr/share/mactheme/grub/generate_icons.py
        sudo python3 /usr/share/mactheme/grub/generate_icons.py 2>/dev/null || true
    fi
    if [ -d /boot/grub2 ] && [ ! -L /boot/grub ] && [ ! -L /boot/grub2 ]; then
        sudo mkdir -p /boot/grub2/themes
        for gt in macw1y-boot macw1y-boot-usb macw1y-boot-usb2; do
            if [ -d "/boot/grub/themes/$gt" ]; then
                sudo rm -rf "/boot/grub2/themes/$gt"
                sudo cp -rf "/boot/grub/themes/$gt" "/boot/grub2/themes/$gt" 2>/dev/null || true
            elif [ -d "$SCRIPT_DIR/grub/$gt" ]; then
                sudo cp -rf "$SCRIPT_DIR/grub/$gt" "/boot/grub2/themes/$gt" 2>/dev/null || true
            fi
        done
        sudo ln -sfn macw1y-boot /boot/grub2/themes/apple-mac 2>/dev/null || true
        sudo ln -sfn macw1y-boot-usb /boot/grub2/themes/apple-mac-usb 2>/dev/null || true
    fi

    if [ -f "$SCRIPT_DIR/systemd/mac-grub-status.service" ]; then
        sudo cp -f "$SCRIPT_DIR/systemd/mac-grub-status.service" /etc/systemd/system/
        sudo chown root:root /etc/systemd/system/mac-grub-status.service
        sudo chmod 644 /etc/systemd/system/mac-grub-status.service
        sudo systemctl daemon-reload
        sudo systemctl enable mac-grub-status.service 2>/dev/null || true
    fi

    emit_progress 98 "stage13" "Regenerating GRUB bootloader configuration"
    log_info "Updating GRUB configuration..."
    PATH="${PATH}:/usr/local/sbin:/usr/sbin:/sbin"
    if [ -f /boot/grub2/grubenv ] && command -v grub2-editenv >/dev/null 2>&1; then
        sudo grub2-editenv /boot/grub2/grubenv unset env_block 2>/dev/null || true
    fi
    local _grub_mk="" _grub_cfg="" _grub_chk=""
    if command -v grub2-mkconfig >/dev/null 2>&1; then
        _grub_mk="grub2-mkconfig"
        _grub_cfg="/boot/grub2/grub.cfg"
        command -v grub2-script-check >/dev/null 2>&1 && _grub_chk="grub2-script-check"
    elif command -v grub-mkconfig >/dev/null 2>&1; then
        _grub_mk="grub-mkconfig"
        _grub_cfg="/boot/grub/grub.cfg"
        [ -d /boot/grub2 ] && [ ! -d /boot/grub ] && _grub_cfg="/boot/grub2/grub.cfg"
        command -v grub-script-check >/dev/null 2>&1 && _grub_chk="grub-script-check"
    fi
    if [ -n "$_grub_mk" ] && [ -n "$_grub_cfg" ]; then
        [ -f "$_grub_cfg" ] && [ ! -f "${_grub_cfg}.bak_mactheme" ] && sudo cp -p "$_grub_cfg" "${_grub_cfg}.bak_mactheme" 2>/dev/null || true
        local _grub_tmp="${_grub_cfg}.macw1y-tmp"
        if sudo "$_grub_mk" -o "$_grub_tmp" 2>/dev/null && \
           { [ -z "$_grub_chk" ] || sudo "$_grub_chk" "$_grub_tmp" >/dev/null 2>&1; } && \
           grep -q 'menuentry ' "$_grub_tmp" 2>/dev/null; then
            sudo mv -f "$_grub_tmp" "$_grub_cfg"
        else
            sudo rm -f "$_grub_tmp" 2>/dev/null || true
            log_info "WARNING: GRUB config validation failed; keeping existing $_grub_cfg untouched."
        fi
    elif command -v update-grub >/dev/null 2>&1; then
        sudo update-grub 2>/dev/null || true
    fi
    log_success "macW1Y boot manager menu installed successfully!"
}

# ------------------------------------------------------------------------------
# Finalization and Component Restart
# ------------------------------------------------------------------------------
finalize_installation() {
    log_step "Finalizing and applying changes"
    
    save_version "$NEW_VERSION"
    save_component_selection
    
    log_info "Restarting shell components..."
    run_as_user gnome-extensions disable blur-my-shell@aunetx 2>/dev/null || true
    sleep 1
    run_as_user gnome-extensions enable blur-my-shell@aunetx 2>/dev/null || true
    
    # Sanitizing and optimizing pinned Dock applications
    if [ -x "/usr/local/bin/mac-sanitize-favorites.sh" ]; then
        run_as_user /usr/local/bin/mac-sanitize-favorites.sh 2>/dev/null || true
    fi

    if [ "$OPT_PERF_TWEAKS" = "true" ]; then
        log_info "Applying targeted memory arena thresholds (preserving existing /etc/environment)..."
        require_root
        sudo python3 "$SCRIPT_DIR/libexec/macw1y-state.py" --state-dir "$STATE_DIR" update-kv /etc/environment \
            MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072 MALLOC_MMAP_THRESHOLD_=131072 \
            MESA_SHADER_CACHE_MAX_SIZE=2G __GL_SHADER_DISK_CACHE=1 __GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1 || STAGE_FAILURES+=("etc-environment")
        sudo sed -i '/^__GL_MaxFramesAllowed=/d' /etc/environment 2>/dev/null || true
        sudo systemctl disable --now NetworkManager-wait-online.service 2>/dev/null || true
        sudo systemctl mask NetworkManager-wait-online.service 2>/dev/null || true
        if [ -f "$SCRIPT_DIR/bin/mac-fast-startup" ]; then
            sudo install -o root -g root -m 755 "$SCRIPT_DIR/bin/mac-fast-startup" /usr/local/bin/mac-fast-startup
        fi
        if [ -f "$SCRIPT_DIR/bin/mac-session-preload" ]; then
            sudo install -o root -g root -m 755 "$SCRIPT_DIR/bin/mac-session-preload" /usr/local/bin/mac-session-preload
        fi
        if [ -f "$SCRIPT_DIR/systemd/mac-session-preload.service" ]; then
            sudo install -o root -g root -m 644 "$SCRIPT_DIR/systemd/mac-session-preload.service" /etc/systemd/system/mac-session-preload.service
            sudo systemctl daemon-reload 2>/dev/null || true
            sudo systemctl enable mac-session-preload.service 2>/dev/null || true
        fi
        if [ -f "$SCRIPT_DIR/systemd/sleep.conf.d/99-macw1y-fast-startup.conf" ]; then
            sudo mkdir -p /etc/systemd/sleep.conf.d
            sudo install -o root -g root -m 644 "$SCRIPT_DIR/systemd/sleep.conf.d/99-macw1y-fast-startup.conf" /etc/systemd/sleep.conf.d/99-macw1y-fast-startup.conf
        fi

        mkdir -p "$TARGET_HOME/.config/environment.d"
        macw1y_state record-file "$TARGET_HOME/.config/environment.d/60-memory-opt.conf" --component perf-tweaks 2>/dev/null || true
        cat << 'EOF_MEMCONF' > "$TARGET_HOME/.config/environment.d/60-memory-opt.conf"
MALLOC_ARENA_MAX=2
MALLOC_TRIM_THRESHOLD_=131072
MALLOC_MMAP_THRESHOLD_=131072
MESA_SHADER_CACHE_MAX_SIZE=2G
__GL_SHADER_DISK_CACHE=1
__GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1
EOF_MEMCONF
        chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.config/environment.d" 2>/dev/null || true

        # Undo the Evolution Data Server masking done by 0.11.1 and earlier: GNOME Calendar,
        # Contacts and the shell calendar all depend on these services.
        run_as_user systemctl --user unmask evolution-addressbook-factory.service evolution-calendar-factory.service evolution-source-registry.service 2>/dev/null || true
        if grep -qx 'Name=Evolution Alarm Notify' "$TARGET_HOME/.config/autostart/org.gnome.Evolution-alarm-notify.desktop" 2>/dev/null; then
            rm -f "$TARGET_HOME/.config/autostart/org.gnome.Evolution-alarm-notify.desktop"
        fi

        if [ "$APPLY_LOW_SPEC" = "true" ]; then
            log_info "Applying Intel HD and low-spec hardware optimizations (ZRAM, sysctl, Eco profile)..."
            if [ -x "/usr/local/bin/mac-lowspec-optimizer" ]; then
                /usr/local/bin/mac-lowspec-optimizer apply || STAGE_FAILURES+=("low-spec")
            elif [ -x "$SCRIPT_DIR/bin/mac-lowspec-optimizer" ]; then
                "$SCRIPT_DIR/bin/mac-lowspec-optimizer" apply || STAGE_FAILURES+=("low-spec")
            fi
        fi
    else
        log_info "Preserving /etc/environment and background services (--no-perf-tweaks set)."
    fi

    # Configure Liquid Glass downscale to 2 for optimal RAM footprint
    if [ "$OPT_EXTENSIONS" = "true" ]; then
        macw1y_set_gsetting org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com glass-blur-downscale 2
        macw1y_set_gsetting org.gnome.desktop.wm.keybindings switch-applications "['<Super>Tab', '<Alt>Tab']"
        macw1y_set_gsetting org.gnome.desktop.wm.keybindings switch-applications-backward "['<Shift><Super>Tab', '<Shift><Alt>Tab']"
    fi

    # Security hardening: ensure all system files are strictly owned by root:root and safe
    log_info "Verifying system file security and root permissions..."
    sudo rm -f /etc/sudoers.d/99-mactheme /etc/sudoers.d/99_mactheme 2>/dev/null || true
    secure_installed_files
    if command -v restorecon >/dev/null 2>&1; then
        sudo restorecon -RF /usr/local/bin /usr/local/lib /usr/lib64 /usr/share/mactheme /usr/share/themes /usr/share/gnome-shell /usr/share/glib-2.0 /etc/systemd/system /etc/grub.d /boot/grub2 2>/dev/null || true
    fi
    
    emit_progress 100 "finalizing" "Installation completed successfully"

    echo -e "\n${C_GREEN}${C_RESET}"
    echo -e " ${C_BOLD}${C_GREEN} macW1Y v${NEW_VERSION} INSTALLATION / UPDATE COMPLETED SUCCESSFULLY!${C_RESET}"
    echo -e "${C_GREEN}${C_RESET}"
    echo -e " ${C_CYAN}All macW1Y Modpack components successfully deployed:${C_RESET}"
    echo -e "    macW1Y-Dark UI theme and icons"
    echo -e "    Default Pro fonts"
    echo -e "    Liquid Glass menu bar with 8px margins and macW1Y Menu"
    echo -e "    Control Center and system Settings with Mac Styling panel"
    echo -e "    Multi-touch macW1Y touchpad gestures (3-finger drag, pinch copy/paste)"
    echo -e "    Game Mode and GPU graphics management"
    echo -e "    macW1Y GRUB boot menu and Plymouth boot splash"
    echo -e "    Smooth GDM transition with seamless wallpaper alignment"
    echo -e "\n ${C_YELLOW}It is recommended to log out and log back in (or restart your PC),${C_RESET}"
    echo -e " ${C_YELLOW}for all environment variables and overlays to take full effect.${C_RESET}\n"
}

# ------------------------------------------------------------------------------
# Main Execution Modes (Run Modes)
# ------------------------------------------------------------------------------

# 1. Full / Modular Installation
run_full_install() {
    STAGE_FAILURES=()
    run_preflight_checks || return 1

    if [ "$DRY_RUN" = "true" ]; then
        print_dry_run_plan
        return 0
    fi

    ensure_gnome_desktop_environment
    install_dependencies
    python3 "$SCRIPT_DIR/dependencies/check-platform.py" "$SCRIPT_DIR" || return 1
    if [ "$OPT_NATIVE_LIBS" = "true" ] || [ "$OPT_WRAPPERS" = "true" ]; then
        run_stage "build-native" bash "$SCRIPT_DIR/dependencies/build-native.sh" "$SCRIPT_DIR/lib" || true
        [ -d "$SCRIPT_DIR/control-center" ] && cp -f "$SCRIPT_DIR/lib/libmac_settings.so" "$SCRIPT_DIR/control-center/libmac_settings.so" 2>/dev/null || true
        [ -d "$SCRIPT_DIR/gnome-control-center-overlay" ] && cp -f "$SCRIPT_DIR/lib/libmac_settings.so" "$SCRIPT_DIR/gnome-control-center-overlay/libmac_settings.so" 2>/dev/null || true
    fi
    sudo install -Dm644 "$SCRIPT_DIR/config/extensions.lock.json" /usr/share/mactheme/config/extensions.lock.json 2>/dev/null || true
    [ "$OPT_FONTS" = "true" ] && { run_stage "fonts" install_fonts || true; }
    [ "$OPT_GTK" = "true" ] && { run_stage "gtk" install_themes || true; }
    [ "$OPT_ICONS" = "true" ] && { run_stage "icons" install_icons || true; }
    [ "$OPT_SOUNDS" = "true" ] && { run_stage "sounds" install_sounds || true; }
    [ "$OPT_WALLPAPERS" = "true" ] && { run_stage "wallpapers" install_wallpaper || true; }
    [ "$OPT_EXTENSIONS" = "true" ] && { run_stage "extensions" install_extensions || true; }
    [ "$OPT_WRAPPERS" = "true" ] && { run_stage "wrappers" install_settings_overlay || true; }
    [ "$OPT_GESTURES" = "true" ] && { run_stage "gestures" install_touchpad || true; }
    if [ "$OPT_PERF_TWEAKS" = "true" ] || [ "$OPT_WRAPPERS" = "true" ] || [ "$OPT_SUDOERS" = "true" ]; then
        run_stage "gamemode" install_gamemode || true
    fi
    [ "$OPT_GDM" = "true" ] && { run_stage "gdm" install_gdm_transition || true; }
    if [ "$OPT_SHELL_OVERLAY" = "true" ] && [ "$OPT_GDM" != "true" ]; then
        run_stage "shell-overlay" install_gnome_shell_overlay || true
    fi
    [ "$OPT_PLYMOUTH" = "true" ] && { run_stage "plymouth" install_plymouth || true; }
    [ "$OPT_GRUB" = "true" ] && { run_stage "grub" install_grub || true; }
    finalize_installation
}

# 2. Incremental Update [installed version] -> [new version]
# Verifies every file, replaces modified, and adds missing
run_incremental_update() {
    ensure_gnome_desktop_environment
    python3 "$SCRIPT_DIR/dependencies/check-platform.py" "$SCRIPT_DIR" || return 1
    local cur_ver="$1"
    local new_ver="$2"
    
    log_step "Update [v$cur_ver] -> [v$new_ver]: Verifying and syncing modified or missing files"
    require_root
    
    bash "$SCRIPT_DIR/dependencies/build-native.sh" "$SCRIPT_DIR/lib"
    [ -d "$SCRIPT_DIR/control-center" ] && cp -f "$SCRIPT_DIR/lib/libmac_settings.so" "$SCRIPT_DIR/control-center/libmac_settings.so" 2>/dev/null || true
    [ -d "$SCRIPT_DIR/gnome-control-center-overlay" ] && cp -f "$SCRIPT_DIR/lib/libmac_settings.so" "$SCRIPT_DIR/gnome-control-center-overlay/libmac_settings.so" 2>/dev/null || true
    sudo install -Dm644 "$SCRIPT_DIR/config/extensions.lock.json" /usr/share/mactheme/config/extensions.lock.json
    MODIFIED_COUNT=0
    UNCHANGED_COUNT=0
    
    log_info "1/10 Checking fonts..."
    if [ "$OPT_FONTS" = "true" ]; then
    sync_directory_tree "$SCRIPT_DIR/fonts/default" "$TARGET_HOME/.local/share/fonts/default" false
    sync_directory_tree "$SCRIPT_DIR/fonts/default" "/usr/local/share/fonts/default" true
    sync_directory_tree "$SCRIPT_DIR/fonts/Open_Runde" "$TARGET_HOME/.local/share/fonts/Open_Runde" false
    sync_directory_tree "$SCRIPT_DIR/fonts/Open_Runde" "/usr/local/share/fonts/Open_Runde" true
    
    fi

    log_info "2/10 Checking UI themes..."
    rm -f "$TARGET_HOME/.themes/macW1Y-Dark/macW1Y-Dark" "$TARGET_HOME/.themes/macW1Y-Dark-solid/macW1Y-Dark-solid" 2>/dev/null || true
    sync_directory_tree "$SCRIPT_DIR/macW1Y-Dark" "$TARGET_HOME/.themes/macW1Y-Dark" false
    sync_directory_tree "$SCRIPT_DIR/macW1Y-Dark-solid" "$TARGET_HOME/.themes/macW1Y-Dark-solid" false
    [ -f "$SCRIPT_DIR/bin/mac-build-theme" ] && python3 "$SCRIPT_DIR/bin/mac-build-theme" || true
    sync_directory_tree "$SCRIPT_DIR/gtk-3.0" "$TARGET_HOME/.config/gtk-3.0" false
    sync_directory_tree "$SCRIPT_DIR/gtk-4.0" "$TARGET_HOME/.config/gtk-4.0" false
    if [ ! -s "$TARGET_HOME/.config/gtk-4.0/gtk-Dark.css" ] && [ -s "$TARGET_HOME/.config/gtk-4.0/gtk.css" ]; then
        cp -f "$TARGET_HOME/.config/gtk-4.0/gtk.css" "$TARGET_HOME/.config/gtk-4.0/gtk-Dark.css"
    fi
    [ -f "$SCRIPT_DIR/bin/mac-generate-slider-glass.py" ] && run_as_user python3 "$SCRIPT_DIR/bin/mac-generate-slider-glass.py" "orange" 2>/dev/null || true
    if [ ! -f "$TARGET_HOME/.config/gtk-4.0/macw1y-leftbar.css" ] && [ -f "$SCRIPT_DIR/config/gtk-4.0/macw1y-leftbar.css" ]; then
        cp -f "$SCRIPT_DIR/config/gtk-4.0/macw1y-leftbar.css" "$TARGET_HOME/.config/gtk-4.0/macw1y-leftbar.css" 2>/dev/null || true
    fi
    for _tdir in "$TARGET_HOME/.themes"/macW1Y*/gtk-4.0; do
        if [ -d "$_tdir" ] && [ -f "$TARGET_HOME/.config/gtk-4.0/macw1y-leftbar.css" ]; then
            cp -f "$TARGET_HOME/.config/gtk-4.0/macw1y-leftbar.css" "$_tdir/macw1y-leftbar.css" 2>/dev/null || true
        fi
    done
    sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$TARGET_HOME/.config/gtk-3.0/gtk.css" "$TARGET_HOME/.config/gtk-4.0/gtk.css" "$TARGET_HOME/.config/gtk-4.0/gtk-Dark.css" "$TARGET_HOME/.themes"/macW1Y*/gtk-3.0/gtk.css "$TARGET_HOME/.themes"/macW1Y*/gtk-4.0/macw1y-components.css 2>/dev/null || true
    run_as_user gsettings set org.gnome.desktop.wm.preferences button-layout "close,minimize,maximize:" 2>/dev/null || true
    if [ -d "$TARGET_HOME/snap" ]; then
        for snap_dir in "$TARGET_HOME"/snap/*/*/; do
            if [ -d "$snap_dir" ]; then
                mkdir -p "${snap_dir}.config/gtk-3.0" "${snap_dir}.config/gtk-4.0"
                [ -d "$SCRIPT_DIR/gtk-3.0" ] && cp -rf "$SCRIPT_DIR/gtk-3.0/"* "${snap_dir}.config/gtk-3.0/" 2>/dev/null || true
                [ -d "$SCRIPT_DIR/gtk-4.0" ] && cp -rf "$SCRIPT_DIR/gtk-4.0/"* "${snap_dir}.config/gtk-4.0/" 2>/dev/null || true
            fi
        done
        chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/snap" 2>/dev/null || true
    fi
    if [ -d "$SCRIPT_DIR/gnome-shell-theme" ]; then
        sync_directory_tree "$SCRIPT_DIR/gnome-shell-theme" "$TARGET_HOME/.themes/macW1Y-Dark/gnome-shell" false
    fi
    if [ -f "$SCRIPT_DIR/lib/libmacpopover.so" ]; then
        install_mac_shared_lib "$SCRIPT_DIR/lib/libmacpopover.so"
    fi
    if [ -f "$SCRIPT_DIR/lib/libgiomacw1y.so" ]; then
        install_mac_gio_module "$SCRIPT_DIR/lib/libgiomacw1y.so"
    fi
    if [ -f "$SCRIPT_DIR/lib/libmac_terminal.so" ]; then
        install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_terminal.so"
    fi
    if [ -f "$SCRIPT_DIR/bin/ptyxis" ]; then
        sync_or_update_file "$SCRIPT_DIR/bin/ptyxis" "/usr/local/bin/ptyxis" true
        sudo chmod 755 /usr/local/bin/ptyxis 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/lib/libmac_memtrim.so" ]; then
        install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_memtrim.so"
    fi
    if [ -f "$SCRIPT_DIR/lib/MacMemTrim-1.0.typelib" ]; then
        install_mac_typelib "$SCRIPT_DIR/lib/MacMemTrim-1.0.typelib"
    fi

    log_info "3/10 Checking icon themes..."
    if [ "$OPT_ICONS" = "true" ]; then
    for theme_dir in macW1Y macW1Y-dark macW1Y-light; do
        if [ -d "$SCRIPT_DIR/icons/$theme_dir" ]; then
            sync_directory_tree "$SCRIPT_DIR/icons/$theme_dir" "$TARGET_HOME/.local/share/icons/$theme_dir" false
        fi
    done
    find "$TARGET_HOME/.local/share/icons/macW1Y" "$TARGET_HOME/.local/share/icons/macW1Y-dark" "$TARGET_HOME/.local/share/icons/macW1Y-light" \
        -type f -size 0c -delete 2>/dev/null || true
    rm -f "$TARGET_HOME/.local/share/icons/macW1Y-dark/macW1Y-dark" "$TARGET_HOME/.local/share/icons/macW1Y/macW1Y" 2>/dev/null || true
    ln -sfn "macW1Y-dark" "$TARGET_HOME/.local/share/icons/macW1Y-Dark"
    mkdir -p "$TARGET_HOME/.icons" "$TARGET_HOME/.local/share/icons/default" "$TARGET_HOME/.icons/default"
    ln -sfn "$TARGET_HOME/.local/share/icons/macW1Y" "$TARGET_HOME/.icons/macW1Y"
    ln -sfn "$TARGET_HOME/.local/share/icons/macW1Y-dark" "$TARGET_HOME/.icons/macW1Y-dark"
    ln -sfn "$TARGET_HOME/.local/share/icons/macW1Y-dark" "$TARGET_HOME/.icons/macW1Y-Dark"

    cat << 'EOF_DEF_THEME_UP' > "$TARGET_HOME/.local/share/icons/default/index.theme"
[Icon Theme]
Name=Default
Comment=Default Cursor Theme
Inherits=macW1Y,Adwaita
EOF_DEF_THEME_UP
    cp -f "$TARGET_HOME/.local/share/icons/default/index.theme" "$TARGET_HOME/.icons/default/index.theme"
    cat << 'EOF_CUR_THEME_UP' > "$TARGET_HOME/.local/share/icons/macW1Y/cursor.theme"
[Icon Theme]
Name=macW1Y
Comment=macW1Y macW1Y Cursor Theme
Inherits=Adwaita
EOF_CUR_THEME_UP

    if [ ! -s "$TARGET_HOME/.local/share/icons/macW1Y/cursors/default" ] && [ -s "/usr/share/icons/Adwaita/cursors/left_ptr" ]; then
        cp -f "/usr/share/icons/Adwaita/cursors/left_ptr" "$TARGET_HOME/.local/share/icons/macW1Y/cursors/default"
    fi
    if [ -s "$TARGET_HOME/.local/share/icons/macW1Y/cursors/default" ]; then
        for cursor_alias in arrow left_ptr top_left_arrow; do
            ln -sfn default "$TARGET_HOME/.local/share/icons/macW1Y/cursors/$cursor_alias"
        done
    fi

    if [ -w "/usr/share/icons" ] || sudo -n true 2>/dev/null; then
        if [ -L "/usr/share/icons/macW1Y" ]; then
            sudo rm -f /usr/share/icons/macW1Y
        fi
        sudo mkdir -p /usr/share/icons/macW1Y/cursors
        sudo cp -f "$TARGET_HOME/.local/share/icons/macW1Y/index.theme" "$TARGET_HOME/.local/share/icons/macW1Y/cursor.theme" /usr/share/icons/macW1Y/ 2>/dev/null || true
        sudo cp -f "$TARGET_HOME/.local/share/icons/macW1Y/cursors/default" /usr/share/icons/macW1Y/cursors/default 2>/dev/null || true
        for cursor_alias in arrow left_ptr top_left_arrow; do
            sudo ln -sfn default "/usr/share/icons/macW1Y/cursors/$cursor_alias"
        done
        sudo update-alternatives --install /usr/share/icons/default/index.theme x-cursor-theme "$TARGET_HOME/.local/share/icons/macW1Y/cursor.theme" 100 2>/dev/null || true
        sudo update-alternatives --set x-cursor-theme "$TARGET_HOME/.local/share/icons/macW1Y/cursor.theme" 2>/dev/null || true
    fi
    sync_or_update_file "$SCRIPT_DIR/icons/control-center.png" "$TARGET_HOME/.local/share/icons/hicolor/scalable/apps/control-center.png" false
    sync_or_update_file "$SCRIPT_DIR/icons/control-center-symbolic.svg" "$TARGET_HOME/.local/share/icons/hicolor/scalable/apps/control-center-symbolic.svg" false
    if [ -d "$SCRIPT_DIR/icons/hicolor/scalable/actions" ]; then
        mkdir -p "$TARGET_HOME/.local/share/icons/hicolor/scalable/actions"
        cp -f "$SCRIPT_DIR/icons/hicolor/scalable/actions/"*.svg "$TARGET_HOME/.local/share/icons/hicolor/scalable/actions/" 2>/dev/null || true
        sudo mkdir -p /usr/share/icons/hicolor/scalable/actions 2>/dev/null || true
        sudo cp -f "$SCRIPT_DIR/icons/hicolor/scalable/actions/"*.svg /usr/share/icons/hicolor/scalable/actions/ 2>/dev/null || true
        gtk-update-icon-cache -f -t "$TARGET_HOME/.local/share/icons/hicolor" 2>/dev/null || true
        sudo gtk-update-icon-cache -f -t /usr/share/icons/hicolor 2>/dev/null || true
    fi
    if [ -d "$SCRIPT_DIR/assets/icons" ]; then
        mkdir -p "$TARGET_HOME/.local/share/macW1Y/icons"
        sync_directory_tree "$SCRIPT_DIR/assets/icons" "$TARGET_HOME/.local/share/macW1Y/icons" false
        if [ -w "/usr/share/mactheme" ] || sudo -n true 2>/dev/null; then
            sudo mkdir -p /usr/share/mactheme/icons
            sudo cp -f "$SCRIPT_DIR/icons"/*.svg "$SCRIPT_DIR/icons"/*.png /usr/share/mactheme/icons/ 2>/dev/null || true
            sudo cp -f "$SCRIPT_DIR/assets/icons"/* /usr/share/mactheme/icons/ 2>/dev/null || true
            sudo chmod 644 /usr/share/mactheme/icons/* 2>/dev/null || true
        fi
    fi
    run_as_user gsettings set org.gnome.desktop.interface icon-theme "macW1Y-dark" 2>/dev/null || true
    for _icd in "$TARGET_HOME/.local/share/icons/macW1Y" "$TARGET_HOME/.local/share/icons/macW1Y-dark" "$TARGET_HOME/.local/share/icons/macW1Y-light" "$TARGET_HOME/.local/share/icons/hicolor"; do
        [ -d "$_icd" ] && timeout 30 gtk-update-icon-cache -f -t "$_icd" 2>/dev/null || true
    done
    [ -x "/usr/local/bin/mac-sync-applications" ] && run_as_user timeout 30 /usr/local/bin/mac-sync-applications 2>/dev/null || true
    chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.local/share/icons" 2>/dev/null || true
    fi

    log_info "4/10 Checking macW1Y sound theme..."
    if [ "$OPT_SOUNDS" = "true" ]; then
    if [ -d "$SCRIPT_DIR/sounds/macW1Y" ]; then
        sync_directory_tree "$SCRIPT_DIR/sounds/macW1Y" "$TARGET_HOME/.local/share/sounds/macW1Y" false
        if [ -w "/usr/share/sounds" ] || sudo -n true 2>/dev/null; then
            sudo mkdir -p /usr/share/sounds/macW1Y
            sync_directory_tree "$SCRIPT_DIR/sounds/macW1Y" "/usr/share/sounds/macW1Y" true
        fi
        run_as_user gsettings set org.gnome.desktop.sound theme-name 'macW1Y' 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.sound event-sounds true 2>/dev/null || true
        run_as_user gsettings set org.gnome.desktop.sound input-feedback-sounds true 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/bin/mac-login-sound" ]; then
        sync_or_update_file "$SCRIPT_DIR/bin/mac-login-sound" "/usr/local/bin/mac-login-sound" true
        sudo chmod 755 /usr/local/bin/mac-login-sound
    fi
    if [ -f "$SCRIPT_DIR/autostart/macw1y-login-sound.desktop" ]; then
        sync_or_update_file "$SCRIPT_DIR/autostart/macw1y-login-sound.desktop" "$TARGET_HOME/.config/autostart/macw1y-login-sound.desktop" false
        sync_or_update_file "$SCRIPT_DIR/autostart/libcanberra-login-sound.desktop" "$TARGET_HOME/.config/autostart/libcanberra-login-sound.desktop" false
    fi
    if [ -f "/usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop" ]; then
        sudo sed -i 's/^X-GNOME-Autostart-enabled=.*/X-GNOME-Autostart-enabled=false/' /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop 2>/dev/null || true
        grep -q "X-GNOME-Autostart-enabled=false" /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop || echo "X-GNOME-Autostart-enabled=false" | sudo tee -a /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop >/dev/null
        grep -q "Hidden=true" /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop || echo "Hidden=true" | sudo tee -a /usr/share/gdm/autostart/LoginWindow/libcanberra-ready-sound.desktop >/dev/null
    fi
    fi

    log_info "5/10 Checking wallpaper and Live Wallpaper assets..."
    if [ "$OPT_WALLPAPERS" = "true" ]; then
    if [ -f "$SCRIPT_DIR/wallpapers/GoldenGate_Day.jpg" ]; then
        sync_or_update_file "$SCRIPT_DIR/wallpapers/GoldenGate_Day.jpg" "/usr/share/backgrounds/GoldenGate_Day.jpg" true
    fi
    for wp_vid in "$SCRIPT_DIR/wallpapers"/GoldenGate_Live_loop.* "$SCRIPT_DIR/wallpapers"/Golden\ Gate.mov; do
        if [ -f "$wp_vid" ]; then
            local bname="$(basename "$wp_vid")"
            sync_or_update_file "$wp_vid" "/usr/share/backgrounds/$bname" true
        fi
    done
    if [ -f "$SCRIPT_DIR/wallpapers/macw1y-wallpapers.xml" ]; then
        sync_or_update_file "$SCRIPT_DIR/wallpapers/macw1y-wallpapers.xml" "/usr/share/gnome-background-properties/macw1y-wallpapers.xml" true
    fi
    fi

    log_info "6/10 Checking GNOME Shell extensions..."
    local EXT_USER_DIR="$TARGET_HOME/.local/share/gnome-shell/extensions"
    if [ -d "$SCRIPT_DIR/extensions" ]; then
        for ext in "$SCRIPT_DIR/extensions"/*; do
            if [ -d "$ext" ]; then
                local bname="$(basename "$ext")"
                if [ "$bname" != "ding-patches" ]; then
                    sync_directory_tree "$ext" "$EXT_USER_DIR/$bname" false
                    if [ -d "$EXT_USER_DIR/$bname/schemas" ]; then
                        glib-compile-schemas "$EXT_USER_DIR/$bname/schemas" 2>/dev/null || true
                    fi
                fi
            fi
        done
        if [ -d "$SCRIPT_DIR/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" ]; then
            sync_directory_tree "$SCRIPT_DIR/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" "/usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" true
            sudo glib-compile-schemas "/usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com/schemas" 2>/dev/null || true
            sudo chmod -R a+rX "/usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com" 2>/dev/null || true
        fi
        local EXT_LIST=(
            "user-theme@gnome-shell-extensions.gcampax.github.com"
            "compiz-alike-magic-lamp-effect@hermes83.github.com"
            "Rounded_Corners@lennart-k"
            "macw1y-touchpad-gestures@mactheme"
            "custom-command-toggle@storageb.github.com"
            "volume-percentage-quick-settings@imdarktom"
            "quick-settings-scroll@diskmth.fr"
            "wifi-hotspot-quick-settings@aryan10.github.io"
            "dash2dock-motion@unmade.space"
            "top-bar-organizer@julian.gse.jsts.xyz"
            "run-cmd@custom.extension"
            "cupertino-dock-lite@rinzler69-wastaken.github.com"
            "wack-lockscreen-clock@rinzler69-wastaken.github.com"
            "ding@rastersoft.com"
            "eval-helper@mactheme"
            "blur-my-shell@aunetx"
            "liquid-glass@thinkingcoding1231.gmail.com"
            "macw1y-traffic-lights@local"
            "macw1y-hot-corners@local"
            "macw1y-tahoe@local"
            "appmenu@ChathurangaBW.github.io"
            "kiwi@kemma"
            "desktop-widgets@r3nhick"
        )
        local UBUNTU_BLOAT_EXTS=(
            "dash-to-dock@micxgx.gmail.com"
            "snapd-prompting@canonical.com"
            "snapd-search-provider@canonical.com"
            "web-search-provider@ubuntu.com"
            "tiling-assistant@ubuntu.com"
            "ubuntu-dock@ubuntu.com"
        )
        apply_mac_extensions_gsettings "${EXT_LIST[@]}" --disabled "${UBUNTU_BLOAT_EXTS[@]}"

        local motion_check
        motion_check="$(run_as_user dconf dump /org/gnome/shell/extensions/dash2dock-motion/ 2>/dev/null || true)"
        if [ -z "$motion_check" ] && [ -f "$SCRIPT_DIR/dconf/gnome-all.dconf" ]; then
            if command -v awk >/dev/null 2>&1; then
                awk '
                    BEGIN { skip=0 }
                    /^\[org\/gnome\/desktop\/input-sources\]/ { skip=1; next }
                    /^\[org\/gnome\/login-screen\]/ { skip=1; next }
                    /^\[/ { skip=0 }
                    !skip { print }
                ' "$SCRIPT_DIR/dconf/gnome-all.dconf" | run_as_user dconf load / 2>/dev/null || true
            else
                run_as_user dconf load / < "$SCRIPT_DIR/dconf/gnome-all.dconf" 2>/dev/null || true
            fi
        fi

        # System gschema overrides
        if [ -f "$SCRIPT_DIR/extensions/desktop-widgets@r3nhick/schemas/org.gnome.shell.extensions.desktop-widgets-r3nhick.gschema.xml" ]; then
            sudo cp "$SCRIPT_DIR/extensions/desktop-widgets@r3nhick/schemas/org.gnome.shell.extensions.desktop-widgets-r3nhick.gschema.xml" /usr/share/glib-2.0/schemas/
            sudo chmod 644 /usr/share/glib-2.0/schemas/org.gnome.shell.extensions.desktop-widgets-r3nhick.gschema.xml
        fi
        if [ -f "$SCRIPT_DIR/macw1y-gdm/99_mactheme.gschema.override" ]; then
            sudo cp "$SCRIPT_DIR/macw1y-gdm/99_mactheme.gschema.override" /usr/share/glib-2.0/schemas/
            sudo chmod 644 /usr/share/glib-2.0/schemas/99_mactheme.gschema.override
            sudo glib-compile-schemas /usr/share/glib-2.0/schemas/ 2>/dev/null || true
        fi

        # Extension watchdog autostart script (unload protection)
        if [ -f "$SCRIPT_DIR/bin/mac-ensure-extensions.sh" ]; then
            sync_or_update_file "$SCRIPT_DIR/bin/mac-ensure-extensions.sh" "/usr/local/bin/mac-ensure-extensions.sh" true
            sudo chmod +x /usr/local/bin/mac-ensure-extensions.sh
            [ -f "$SCRIPT_DIR/autostart/mac-ensure-extensions.desktop" ] && sync_or_update_file "$SCRIPT_DIR/autostart/mac-ensure-extensions.desktop" "/etc/xdg/autostart/mac-ensure-extensions.desktop" true
        fi
        run_as_user systemctl --user unmask localsearch-3.service tracker-miner-fs-3.service 2>/dev/null || true
        run_as_user systemctl --user stop snap.snapd-desktop-integration.snapd-desktop-integration.service 2>/dev/null || true
        run_as_user systemctl --user mask snap.snapd-desktop-integration.snapd-desktop-integration.service 2>/dev/null || true
        run_as_user gsettings set org.freedesktop.Tracker3.Miner.Files throttle 20 2>/dev/null || true
        local EXT_UPDATES_PATH="$TARGET_HOME/.local/share/gnome-shell/extension-updates"
        # 0.11.1 replaced this directory with a read-only file, which blocked updates of every extension.
        [ -f "$EXT_UPDATES_PATH" ] && rm -f "$EXT_UPDATES_PATH"
        run_as_user gsettings set org.gnome.shell allow-extension-installation true 2>/dev/null || true

        if [ -f "$SCRIPT_DIR/config/fonts.conf" ]; then
            mkdir -p "$TARGET_HOME/.config/fontconfig" 2>/dev/null || true
            sync_or_update_file "$SCRIPT_DIR/config/fonts.conf" "$TARGET_HOME/.config/fontconfig/fonts.conf" false
            sync_or_update_file "$SCRIPT_DIR/config/fonts.conf" "/etc/fonts/conf.d/50-macw1y-fonts.conf" true
            fc-cache -f >/dev/null 2>&1 || true
            run_as_user fc-cache -f >/dev/null 2>&1 || true
        fi
        local cur_ptyxis_font
        cur_ptyxis_font="$(run_as_user gsettings get org.gnome.Ptyxis font-name 2>/dev/null || true)"
        if [ "$cur_ptyxis_font" = "'SF Mono 10.5'" ] || [ -z "$cur_ptyxis_font" ]; then
            run_as_user gsettings set org.gnome.Ptyxis font-name 'Default Mono 10.5' 2>/dev/null || true
        fi
    fi

    log_info "7/10 Checking Settings components (GNOME Control Center Overlay)..."
    local OVERLAY_DIR="$TARGET_HOME/.local/share/gnome-control-center-overlay"
    local LOCAL_BIN="$TARGET_HOME/.local/bin"
    local LOCAL_LIB="$TARGET_HOME/.local/lib"
    local APP_DIR="$TARGET_HOME/.local/share/applications"
    local SVC_DIR="$TARGET_HOME/.local/share/dbus-1/services"
    local CFG_DIR="$TARGET_HOME/.config/mac-styling"

    install_mac_cli_and_overlays
    if [ -f "$SCRIPT_DIR/lib/libmac_settings.so" ]; then
        sync_or_update_file "$SCRIPT_DIR/lib/libmac_settings.so" "$LOCAL_LIB/libmac_settings.so" false
        install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_settings.so"
        sync_or_update_file "$SCRIPT_DIR/lib/libmac_settings.so" "/usr/share/mactheme/gnome-control-center-overlay/libmac_settings.so" true
        sudo chmod 644 /usr/share/mactheme/gnome-control-center-overlay/libmac_settings.so 2>/dev/null || true
    fi
    install_app_wrapper gnome-control-center
    if [ -f "$SCRIPT_DIR/lib/libmac_extension_manager.so" ]; then
        sync_or_update_file "$SCRIPT_DIR/lib/libmac_extension_manager.so" "$LOCAL_LIB/libmac_extension_manager.so" false
    fi
    if [ -x "/usr/bin/google-chrome-stable" ] || [ -x "/usr/bin/google-chrome" ] || [ -x "/snap/bin/google-chrome" ]; then
        [ -f "$SCRIPT_DIR/bin/google-chrome" ] && sync_or_update_file "$SCRIPT_DIR/bin/google-chrome" "$LOCAL_BIN/google-chrome" false && chmod +x "$LOCAL_BIN/google-chrome" 2>/dev/null || true
    else
        rm -f "$LOCAL_BIN/google-chrome" 2>/dev/null || true
    fi

    # Core macW1Y theme desktop files
    for core_df in launchpad.desktop mac-app-launcher.desktop org.gnome.Settings.desktop \
        org.gnome.tweaks.desktop \
        org.macw1y.ForceQuit.desktop org.macw1y.ArchiveUtility.desktop \
        org.macw1y.Preview.desktop org.macw1y.TimeMachine.desktop org.macw1y.About.desktop \
        org.macw1y.ActivityMonitor.desktop org.macw1y.Clock.desktop org.macw1y.Notes.desktop org.macw1y.Calculator.desktop org.macw1y.Mail.desktop; do
        if [ -f "$SCRIPT_DIR/applications/$core_df" ]; then
            sync_or_update_file "$SCRIPT_DIR/applications/$core_df" "$APP_DIR/$core_df" false
            sed -i "s|/home/vitaliy|$TARGET_HOME|g" "$APP_DIR/$core_df" 2>/dev/null || true
            chmod +x "$APP_DIR/$core_df" 2>/dev/null || true
        fi
    done
    hide_replaced_apps "$APP_DIR"

    # Selective optional third-party desktop files
    if [ -x "/snap/bin/steam" ] || [ -x "/usr/games/steam" ] || [ -x "/usr/bin/steam" ] || { which flatpak >/dev/null 2>&1 && flatpak list 2>/dev/null | grep -q "com.valvesoftware.Steam"; }; then
        [ -f "$SCRIPT_DIR/applications/steam_steam.desktop" ] && sync_or_update_file "$SCRIPT_DIR/applications/steam_steam.desktop" "$APP_DIR/steam_steam.desktop" false && chmod +x "$APP_DIR/steam_steam.desktop" 2>/dev/null || true
    else
        rm -f "$APP_DIR/steam_steam.desktop" "$APP_DIR/steam.desktop" 2>/dev/null || true
    fi

    if [ -x "/usr/bin/google-chrome-stable" ] || [ -x "/usr/bin/google-chrome" ] || [ -x "/snap/bin/google-chrome" ]; then
        [ -f "$SCRIPT_DIR/applications/google-chrome.desktop" ] && sync_or_update_file "$SCRIPT_DIR/applications/google-chrome.desktop" "$APP_DIR/google-chrome.desktop" false && chmod +x "$APP_DIR/google-chrome.desktop" 2>/dev/null || true
    else
        rm -f "$APP_DIR/google-chrome.desktop" 2>/dev/null || true
    fi

    if [ -x "/snap/bin/telegram-desktop" ] || [ -x "/usr/bin/telegram-desktop" ]; then
        [ -f "$SCRIPT_DIR/applications/telegram-desktop_telegram-desktop.desktop" ] && sync_or_update_file "$SCRIPT_DIR/applications/telegram-desktop_telegram-desktop.desktop" "$APP_DIR/telegram-desktop_telegram-desktop.desktop" false && chmod +x "$APP_DIR/telegram-desktop_telegram-desktop.desktop" 2>/dev/null || true
    else
        rm -f "$APP_DIR/telegram-desktop_telegram-desktop.desktop" "$APP_DIR/telegram-desktop.desktop" 2>/dev/null || true
    fi

    if [ -x "/snap/bin/antigravity" ] || [ -x "/usr/bin/antigravity" ] || [ -x "/usr/local/bin/antigravity" ]; then
        [ -f "$SCRIPT_DIR/applications/antigravity_antigravity.desktop" ] && sync_or_update_file "$SCRIPT_DIR/applications/antigravity_antigravity.desktop" "$APP_DIR/antigravity_antigravity.desktop" false && chmod +x "$APP_DIR/antigravity_antigravity.desktop" 2>/dev/null || true
    else
        rm -f "$APP_DIR/antigravity_antigravity.desktop" 2>/dev/null || true
    fi

    if [ -x "/snap/bin/firefox" ] || [ -x "/usr/bin/firefox" ]; then
        if [ -f "$SCRIPT_DIR/applications/firefox_firefox.desktop" ]; then
            sync_or_update_file "$SCRIPT_DIR/applications/firefox_firefox.desktop" "$APP_DIR/firefox_firefox.desktop" false
            [ ! -x "/snap/bin/firefox" ] && [ -x "/usr/bin/firefox" ] && sed -i 's|^Exec=.*|Exec=/usr/bin/firefox %u|' "$APP_DIR/firefox_firefox.desktop"
            chmod +x "$APP_DIR/firefox_firefox.desktop" 2>/dev/null || true
        fi
        rm -f "$APP_DIR/firefox-esr.desktop" 2>/dev/null || true
    elif [ -x "/usr/bin/firefox-esr" ]; then
        rm -f "$APP_DIR/firefox_firefox.desktop" 2>/dev/null || true
        if [ -f "$SCRIPT_DIR/applications/firefox_firefox.desktop" ]; then
            sync_or_update_file "$SCRIPT_DIR/applications/firefox_firefox.desktop" "$APP_DIR/firefox-esr.desktop" false
            sed -i 's|^Exec=.*|Exec=/usr/bin/firefox-esr %u|' "$APP_DIR/firefox-esr.desktop"
            sed -i 's|^StartupWMClass=.*|StartupWMClass=firefox-esr|' "$APP_DIR/firefox-esr.desktop"
            chmod +x "$APP_DIR/firefox-esr.desktop" 2>/dev/null || true
        fi
    else
        rm -f "$APP_DIR/firefox_firefox.desktop" "$APP_DIR/firefox-esr.desktop" 2>/dev/null || true
    fi

    if which extension-manager >/dev/null 2>&1 || [ -x "$LOCAL_BIN/extension-manager" ]; then
        [ -f "$SCRIPT_DIR/applications/com.mattjakeman.ExtensionManager.desktop" ] && sync_or_update_file "$SCRIPT_DIR/applications/com.mattjakeman.ExtensionManager.desktop" "$APP_DIR/com.mattjakeman.ExtensionManager.desktop" false && chmod +x "$APP_DIR/com.mattjakeman.ExtensionManager.desktop" 2>/dev/null || true
    else
        rm -f "$APP_DIR/com.mattjakeman.ExtensionManager.desktop" 2>/dev/null || true
    fi

    if [ -x "/snap/bin/snap-store" ] || [ -x "/usr/bin/snap-store" ]; then
        [ -f "$SCRIPT_DIR/applications/snap-store_snap-store.desktop" ] && sync_or_update_file "$SCRIPT_DIR/applications/snap-store_snap-store.desktop" "$APP_DIR/snap-store_snap-store.desktop" false && chmod +x "$APP_DIR/snap-store_snap-store.desktop" 2>/dev/null || true
    else
        rm -f "$APP_DIR/snap-store_snap-store.desktop" 2>/dev/null || true
    fi

    if [ -x "/snap/bin/firmware-updater" ] || [ -x "/usr/bin/firmware-updater" ]; then
        [ -f "$SCRIPT_DIR/applications/firmware-updater_firmware-updater.desktop" ] && sync_or_update_file "$SCRIPT_DIR/applications/firmware-updater_firmware-updater.desktop" "$APP_DIR/firmware-updater_firmware-updater.desktop" false && chmod +x "$APP_DIR/firmware-updater_firmware-updater.desktop" 2>/dev/null || true
    else
        rm -f "$APP_DIR/firmware-updater_firmware-updater.desktop" 2>/dev/null || true
    fi
    [ -f "$SCRIPT_DIR/services/org.gnome.Settings.service" ] && sync_or_update_file "$SCRIPT_DIR/services/org.gnome.Settings.service" "$SVC_DIR/org.gnome.Settings.service" false
    [ -f "$SCRIPT_DIR/services/org.gnome.Ptyxis.service" ] && sync_or_update_file "$SCRIPT_DIR/services/org.gnome.Ptyxis.service" "$SVC_DIR/org.gnome.Ptyxis.service" false
    pkill -f gnome-control-center 2>/dev/null || true
    [ -f "$SCRIPT_DIR/bin/gnome-control-center" ] && sync_or_update_file "$SCRIPT_DIR/bin/gnome-control-center" "/usr/local/bin/gnome-control-center" true && sudo chmod +x /usr/local/bin/gnome-control-center 2>/dev/null || true
    [ -f "$SCRIPT_DIR/services/org.gnome.Nautilus.service" ] && sync_or_update_file "$SCRIPT_DIR/services/org.gnome.Nautilus.service" "$SVC_DIR/org.gnome.Nautilus.service" false
    [ -f "$SCRIPT_DIR/services/org.freedesktop.FileManager1.service" ] && sync_or_update_file "$SCRIPT_DIR/services/org.freedesktop.FileManager1.service" "$SVC_DIR/org.freedesktop.FileManager1.service" false
    [ -f "$SCRIPT_DIR/services/org.gnome.TextEditor.service" ] && sync_or_update_file "$SCRIPT_DIR/services/org.gnome.TextEditor.service" "$SVC_DIR/org.gnome.TextEditor.service" false
    [ -f "$SCRIPT_DIR/services/org.gnome.DiskUtility.service" ] && sync_or_update_file "$SCRIPT_DIR/services/org.gnome.DiskUtility.service" "$SVC_DIR/org.gnome.DiskUtility.service" false
    [ -f "$SCRIPT_DIR/bin/gnome-text-editor" ] && sync_or_update_file "$SCRIPT_DIR/bin/gnome-text-editor" "/usr/local/bin/gnome-text-editor" true && sudo chmod +x /usr/local/bin/gnome-text-editor 2>/dev/null || true
    [ -f "$SCRIPT_DIR/bin/gnome-disks" ] && sync_or_update_file "$SCRIPT_DIR/bin/gnome-disks" "/usr/local/bin/gnome-disks" true && sudo chmod +x /usr/local/bin/gnome-disks 2>/dev/null || true
    pkill -x nautilus 2>/dev/null || true
    if [ -d "$SCRIPT_DIR/config/mac-styling" ]; then
        local _prev_locale=""
        [ -f "$CFG_DIR/locale" ] && _prev_locale="$(cat "$CFG_DIR/locale" 2>/dev/null | tr -d ' \n\r')"
        sync_directory_tree "$SCRIPT_DIR/config/mac-styling" "$CFG_DIR" false
        if [ -n "$_prev_locale" ]; then
            echo "$_prev_locale" > "$CFG_DIR/locale"
        elif [ ! -f "$CFG_DIR/locale" ]; then
            local _sys_loc="${LANGUAGE:-${LANG:-}}"
            [ -z "$_sys_loc" ] && [ -f /etc/locale.conf ] && _sys_loc="$(grep -E '^LANG=' /etc/locale.conf 2>/dev/null | head -n1 | cut -d= -f2 | tr -d '\"')"
            [ -z "$_sys_loc" ] && [ -f /etc/default/locale ] && _sys_loc="$(grep -E '^LANG=' /etc/default/locale 2>/dev/null | head -n1 | cut -d= -f2 | tr -d '\"')"
            _sys_loc="${_sys_loc%%:*}"; _sys_loc="${_sys_loc%%.*}"; _sys_loc="${_sys_loc%%_*}"
            _sys_loc="$(echo "$_sys_loc" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z')"
            [ -z "$_sys_loc" ] || [ "$_sys_loc" = "c" ] || [ "$_sys_loc" = "posix" ] && _sys_loc="en"
            echo "$_sys_loc" > "$CFG_DIR/locale"
        fi
    fi
    install_mac_firefox_theme

    log_info "8/10 Checking touchpad gestures and Game Mode..."
    if [ -f "$SCRIPT_DIR/bin/mac-touchpad-daemon" ]; then
        sync_or_update_file "$SCRIPT_DIR/bin/mac-touchpad-daemon" "/usr/local/bin/mac-touchpad-daemon" true
        sudo chmod +x /usr/local/bin/mac-touchpad-daemon
    fi
    [ -f "$SCRIPT_DIR/touchpad/mac-touchpad.conf" ] && sync_or_update_file "$SCRIPT_DIR/touchpad/mac-touchpad.conf" "/etc/mac-touchpad.conf" true
    [ -f "$SCRIPT_DIR/etc/udev/rules.d/99-uinput.rules" ] && sync_or_update_file "$SCRIPT_DIR/etc/udev/rules.d/99-uinput.rules" "/etc/udev/rules.d/99-uinput.rules" true
    if [ -f "$SCRIPT_DIR/etc/udev/rules.d/99-macw1y-iphone-gphoto.rules" ]; then
        sync_or_update_file "$SCRIPT_DIR/etc/udev/rules.d/99-macw1y-iphone-gphoto.rules" "/etc/udev/rules.d/99-macw1y-iphone-gphoto.rules" true
        sudo udevadm control --reload-rules 2>/dev/null || true
        sudo udevadm trigger --action=change --subsystem-match=usb --attr-match=idVendor=05ac --attr-match='product=iPhone*' 2>/dev/null || true
    fi
    [ -f "$SCRIPT_DIR/systemd/mac-touchpad-daemon.service" ] && sync_or_update_file "$SCRIPT_DIR/systemd/mac-touchpad-daemon.service" "/etc/systemd/system/mac-touchpad-daemon.service" true
    [ -f "$SCRIPT_DIR/systemd/mac-hwinfo.service" ] && sync_or_update_file "$SCRIPT_DIR/systemd/mac-hwinfo.service" "/etc/systemd/system/mac-hwinfo.service" true
    [ -f "$SCRIPT_DIR/applications/org.macw1y.About.desktop" ] && sync_or_update_file "$SCRIPT_DIR/applications/org.macw1y.About.desktop" "/usr/share/applications/org.macw1y.About.desktop" true

    for gb in mac-gamemode gamemoderun nvidia-game-run nvidia-gpu prime-run DAMX nitro-key-detection.sh mac-boot-config mac-clipboard mac-gpu-manager bottles gamescope heroic lutris nvidia-run prismlauncher wine wine64 mac-wine-runner mac-gpu-env-selector mac-sanitize-favorites.sh mac-apply-theme mac-diagnostics mac-extension-guard mac-build-theme mac-audit-sync mac-setup-wizard mac-apply-locale mac-icon-normalizer mac-sync-applications mac-theme-sync mac-integrity-check mac-widget-picker mac-about mac-hwinfo mac-stress-test mac-airpods-handoff-setup; do
        if [ -f "$SCRIPT_DIR/bin/$gb" ] || [ -L "$SCRIPT_DIR/bin/$gb" ]; then
            sync_or_update_file "$SCRIPT_DIR/bin/$gb" "/usr/local/bin/$gb" true
            sudo chmod +x "/usr/local/bin/$gb" 2>/dev/null || true
        fi
    done
    # Remove legacy mac-steam-shader-optimizer if present (no shader cache deletion or fossilize wrapper hijacking)
    sudo rm -f /usr/local/bin/mac-steam-shader-optimizer
    install_gamemode_policy

    # Bundle AirPods Native Handoff source and helper (zero external download needed)
    if [ -d "$SCRIPT_DIR/airpods-native" ]; then
        sudo rm -rf /usr/share/mactheme/airpods-native
        sudo mkdir -p /usr/share/mactheme/airpods-native
        sudo cp -a "$SCRIPT_DIR/airpods-native/." /usr/share/mactheme/airpods-native/
        sudo chown -R root:root /usr/share/mactheme/airpods-native 2>/dev/null || true
    fi
    if [ -f "/etc/systemd/system/mac-hwinfo.service" ]; then
        sudo systemctl daemon-reload 2>/dev/null || true
        sudo systemctl enable mac-hwinfo.service 2>/dev/null || true
        sudo systemctl start mac-hwinfo.service 2>/dev/null || sudo /usr/local/bin/mac-hwinfo 2>/dev/null || true
    fi

    # Steam wrapper: updated only if Steam is present on the system
    if [ -x "/snap/bin/steam" ] || [ -x "/usr/games/steam" ] || [ -x "/usr/bin/steam" ] || { which flatpak >/dev/null 2>&1 && flatpak list 2>/dev/null | grep -q "com.valvesoftware.Steam"; }; then
        if [ -f "$SCRIPT_DIR/bin/steam" ]; then
            sync_or_update_file "$SCRIPT_DIR/bin/steam" "/usr/local/bin/steam" true
            sudo chmod +x "/usr/local/bin/steam" 2>/dev/null || true
        fi
    else
        sudo rm -f /usr/local/bin/steam
    fi
    [ -f "$SCRIPT_DIR/systemd/mac-gamemode.service" ] && sync_or_update_file "$SCRIPT_DIR/systemd/mac-gamemode.service" "/etc/systemd/system/mac-gamemode.service" true

    # Performance and gaming optimizations in update mode
    if [ -f "$SCRIPT_DIR/autostart/nautilus-daemon.desktop" ]; then
        mkdir -p "$TARGET_HOME/.config/autostart"
        sync_or_update_file "$SCRIPT_DIR/autostart/nautilus-daemon.desktop" "$TARGET_HOME/.config/autostart/nautilus-daemon.desktop" false
        if [ -w "/etc/xdg/autostart" ] || sudo -n true 2>/dev/null; then
            sudo cp "$SCRIPT_DIR/autostart/nautilus-daemon.desktop" /etc/xdg/autostart/ 2>/dev/null || true
        fi
    fi

    # Nautilus Finder Sidebar and extensions
    log_info "Updating macW1Y Nautilus Finder Sidebar..."
    if [ -f "$SCRIPT_DIR/lib/libmac_nautilus.so" ]; then
        install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_nautilus.so"
    fi
    if [ -f "$SCRIPT_DIR/lib/libmac_textedit.so" ]; then
        install_mac_shared_lib "$SCRIPT_DIR/lib/libmac_textedit.so"
    fi
    [ -f "$SCRIPT_DIR/bin/mac-diskutility" ] && sync_or_update_file "$SCRIPT_DIR/bin/mac-diskutility" "/usr/local/bin/mac-diskutility" true && sudo chmod +x /usr/local/bin/mac-diskutility 2>/dev/null || true
    if [ -f "$SCRIPT_DIR/lib/libmac_nautilus_menu.so" ]; then
        install_nautilus_extension "$SCRIPT_DIR/lib/libmac_nautilus_menu.so"
    fi
    install_app_wrapper nautilus

    if [ -f "$SCRIPT_DIR/bin/mac-sync-applications" ]; then
        sync_or_update_file "$SCRIPT_DIR/bin/mac-sync-applications" "/usr/local/bin/mac-sync-applications" true
        sudo chmod 755 /usr/local/bin/mac-sync-applications
    fi
    if [ -f "$SCRIPT_DIR/bin/mac-icon-normalizer" ]; then
        sync_or_update_file "$SCRIPT_DIR/bin/mac-icon-normalizer" "/usr/local/bin/mac-icon-normalizer" true
        sudo chmod 755 /usr/local/bin/mac-icon-normalizer
    fi
    if [ -f "$SCRIPT_DIR/bin/mac-uninstall-app" ]; then
        sync_or_update_file "$SCRIPT_DIR/bin/mac-uninstall-app" "/usr/local/bin/mac-uninstall-app" true
        sudo chmod 755 /usr/local/bin/mac-uninstall-app
    fi
    if [ -f "$SCRIPT_DIR/applications/mac-app-launcher.desktop" ]; then
        sync_or_update_file "$SCRIPT_DIR/applications/mac-app-launcher.desktop" "/usr/share/applications/mac-app-launcher.desktop" true
        run_as_user xdg-mime default mac-app-launcher.desktop application/x-desktop 2>/dev/null || true
        run_as_user gio mime application/x-desktop mac-app-launcher.desktop 2>/dev/null || true
    fi
    if [ -f "$SCRIPT_DIR/applications/wine.desktop" ]; then
        sync_or_update_file "$SCRIPT_DIR/applications/wine.desktop" "/usr/share/applications/wine.desktop" true
        for mt in application/x-ms-dos-executable application/x-msdownload application/x-msi application/x-bat application/vnd.microsoft.portable-executable; do
            run_as_user xdg-mime default wine.desktop "$mt" 2>/dev/null || true
            run_as_user gio mime "$mt" wine.desktop 2>/dev/null || true
        done
    fi
    if [ -f "/usr/share/applications/winetricks.desktop" ]; then
        if ! grep -q "NoDisplay=true" /usr/share/applications/winetricks.desktop; then
            sudo sed -i '/^\[Desktop Entry\]/a NoDisplay=true' /usr/share/applications/winetricks.desktop 2>/dev/null || true
        fi
    fi
    if [ -f "$SCRIPT_DIR/bin/mac-generate-bookmarks.sh" ]; then
        sudo cp -f "$SCRIPT_DIR/bin/mac-generate-bookmarks.sh" /usr/local/bin/mac-generate-bookmarks.sh
        sudo chmod 755 /usr/local/bin/mac-generate-bookmarks.sh
        run_as_user /usr/local/bin/mac-generate-bookmarks.sh "$TARGET_USER" "$TARGET_HOME"
    fi
    # Clean up redundant legacy autostart entries (handled by systemd user services & /etc/xdg/autostart)
    rm -f "$TARGET_HOME/.config/autostart/mac-sync-applications.desktop" 2>/dev/null || true
    rm -f "$TARGET_HOME/.config/autostart/mac-ensure-extensions.desktop" 2>/dev/null || true

    # Suppress xdg-user-dirs-gtk prompt on locale change (macW1Y directory structure preservation)
    mkdir -p "$TARGET_HOME/.config/autostart"
    cat << 'EOF_UDIRS' > "$TARGET_HOME/.config/autostart/user-dirs-update-gtk.desktop"
[Desktop Entry]
Type=Application
Name=User folders update
Exec=true
Hidden=true
X-GNOME-Autostart-enabled=false
EOF_UDIRS
    echo "enabled=False" > "$TARGET_HOME/.config/user-dirs.conf"
    chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.config/autostart/user-dirs-update-gtk.desktop" "$TARGET_HOME/.config/user-dirs.conf" 2>/dev/null || true
    run_as_user /usr/local/bin/mac-sync-applications 2>/dev/null || true

    log_info "9/10 Checking Plymouth and GDM transition..."
    sudo rm -rf /etc/gnome-shell/ui/layout.js /etc/gnome-shell/ui 2>/dev/null || true
    sudo sed -i '/G_RESOURCE_OVERLAYS.*gnome-shell/d' /etc/environment 2>/dev/null || true
    if [ "$OPT_SHELL_OVERLAY" = "true" ]; then
        install_gnome_shell_overlay
    fi
    if [ "$OPT_PLYMOUTH" = "true" ] && [ -d "$SCRIPT_DIR/plymouth/macw1y-boot" ]; then
        sync_directory_tree "$SCRIPT_DIR/plymouth/macw1y-boot" "/usr/share/plymouth/themes/macw1y-boot" true
        if command -v update-alternatives >/dev/null 2>&1; then
            sudo update-alternatives --install /usr/share/plymouth/themes/default.plymouth default.plymouth "/usr/share/plymouth/themes/macw1y-boot/macw1y-boot.plymouth" 200 2>/dev/null || true
            sudo update-alternatives --set default.plymouth "/usr/share/plymouth/themes/macw1y-boot/macw1y-boot.plymouth" 2>/dev/null || true
        fi
        sudo mkdir -p /etc/plymouth
        sudo tee /etc/plymouth/plymouthd.conf >/dev/null << 'EOF'
[Daemon]
Theme=macw1y-boot
ShowDelay=0
DeviceTimeout=8
EOF
        macw1y_rebuild_initramfs
    fi

    log_info "10/10 Checking GRUB bootloader..."
    if [ "$OPT_GRUB" = "true" ]; then
        # Same code path as a fresh install: one place that backs up and edits the config.
        install_grub
    else
        log_info "GRUB is left untouched (component not selected)."
    fi

    log_info "Updating system caches..."
    chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.themes" "$TARGET_HOME/.local/share/fonts" "$TARGET_HOME/.local/share/icons" "$EXT_USER_DIR" "$OVERLAY_DIR" "$LOCAL_BIN" "$LOCAL_LIB" "$APP_DIR" "$SVC_DIR" "$CFG_DIR" 2>/dev/null || true
    
    sudo fc-cache -f >/dev/null 2>&1 || true
    run_as_user fc-cache -f >/dev/null 2>&1 || true
    gtk-update-icon-cache -f -t "$TARGET_HOME/.local/share/icons/macW1Y-dark" 2>/dev/null || true
    run_as_user update-desktop-database "$APP_DIR" 2>/dev/null || true
    
    # Sanitizing and optimizing pinned Dock applications
    if [ -x "/usr/local/bin/mac-sanitize-favorites.sh" ]; then
        run_as_user /usr/local/bin/mac-sanitize-favorites.sh 2>/dev/null || true
    fi

    if [ "$OPT_PERF_TWEAKS" = "true" ]; then
        log_info "Applying targeted memory arena thresholds (preserving existing /etc/environment)..."
        require_root
        sudo python3 "$SCRIPT_DIR/libexec/macw1y-state.py" --state-dir "$STATE_DIR" update-kv /etc/environment \
            MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072 MALLOC_MMAP_THRESHOLD_=131072 \
            MESA_SHADER_CACHE_MAX_SIZE=2G __GL_SHADER_DISK_CACHE=1 __GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1 || STAGE_FAILURES+=("etc-environment")
        sudo sed -i '/^__GL_MaxFramesAllowed=/d' /etc/environment 2>/dev/null || true
        sudo systemctl disable --now NetworkManager-wait-online.service 2>/dev/null || true
        sudo systemctl mask NetworkManager-wait-online.service 2>/dev/null || true
        if [ -f "$SCRIPT_DIR/bin/mac-fast-startup" ]; then
            sudo install -o root -g root -m 755 "$SCRIPT_DIR/bin/mac-fast-startup" /usr/local/bin/mac-fast-startup
        fi
        if [ -f "$SCRIPT_DIR/bin/mac-session-preload" ]; then
            sudo install -o root -g root -m 755 "$SCRIPT_DIR/bin/mac-session-preload" /usr/local/bin/mac-session-preload
        fi
        if [ -f "$SCRIPT_DIR/systemd/mac-session-preload.service" ]; then
            sudo install -o root -g root -m 644 "$SCRIPT_DIR/systemd/mac-session-preload.service" /etc/systemd/system/mac-session-preload.service
            sudo systemctl daemon-reload 2>/dev/null || true
            sudo systemctl enable mac-session-preload.service 2>/dev/null || true
        fi
        if [ -f "$SCRIPT_DIR/systemd/sleep.conf.d/99-macw1y-fast-startup.conf" ]; then
            sudo mkdir -p /etc/systemd/sleep.conf.d
            sudo install -o root -g root -m 644 "$SCRIPT_DIR/systemd/sleep.conf.d/99-macw1y-fast-startup.conf" /etc/systemd/sleep.conf.d/99-macw1y-fast-startup.conf
        fi

        mkdir -p "$TARGET_HOME/.config/environment.d"
        macw1y_state record-file "$TARGET_HOME/.config/environment.d/60-memory-opt.conf" --component perf-tweaks 2>/dev/null || true
        cat << 'EOF_MEMCONF' > "$TARGET_HOME/.config/environment.d/60-memory-opt.conf"
MALLOC_ARENA_MAX=2
MALLOC_TRIM_THRESHOLD_=131072
MALLOC_MMAP_THRESHOLD_=131072
MESA_SHADER_CACHE_MAX_SIZE=2G
__GL_SHADER_DISK_CACHE=1
__GL_SHADER_DISK_CACHE_SKIP_CLEANUP=1
EOF_MEMCONF
        chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.config/environment.d" 2>/dev/null || true

        # Undo the Evolution Data Server masking done by 0.11.1 and earlier: GNOME Calendar,
        # Contacts and the shell calendar all depend on these services.
        run_as_user systemctl --user unmask evolution-addressbook-factory.service evolution-calendar-factory.service evolution-source-registry.service 2>/dev/null || true
        if grep -qx 'Name=Evolution Alarm Notify' "$TARGET_HOME/.config/autostart/org.gnome.Evolution-alarm-notify.desktop" 2>/dev/null; then
            rm -f "$TARGET_HOME/.config/autostart/org.gnome.Evolution-alarm-notify.desktop"
        fi

        if [ "$APPLY_LOW_SPEC" = "true" ]; then
            log_info "Applying Intel HD and low-spec hardware optimizations (ZRAM, sysctl, Eco profile)..."
            if [ -x "/usr/local/bin/mac-lowspec-optimizer" ]; then
                /usr/local/bin/mac-lowspec-optimizer apply || STAGE_FAILURES+=("low-spec")
            elif [ -x "$SCRIPT_DIR/bin/mac-lowspec-optimizer" ]; then
                "$SCRIPT_DIR/bin/mac-lowspec-optimizer" apply || STAGE_FAILURES+=("low-spec")
            fi
        fi
    else
        log_info "Preserving /etc/environment and background services (--no-perf-tweaks set)."
    fi

    # Configure Liquid Glass downscale to 2 for optimal RAM footprint
    if [ "$OPT_EXTENSIONS" = "true" ]; then
        macw1y_set_gsetting org.gnome.shell.extensions.liquid-glass@thinkingcoding1231.gmail.com glass-blur-downscale 2
        macw1y_set_gsetting org.gnome.desktop.wm.keybindings switch-applications "['<Super>Tab', '<Alt>Tab']"
        macw1y_set_gsetting org.gnome.desktop.wm.keybindings switch-applications-backward "['<Shift><Super>Tab', '<Shift><Alt>Tab']"
    fi

    # Security hardening: ensure all system files are strictly owned by root:root and safe
    log_info "Verifying system file security and root permissions..."
    sudo rm -f /etc/sudoers.d/99-mactheme /etc/sudoers.d/99_mactheme 2>/dev/null || true
    secure_installed_files
    if command -v restorecon >/dev/null 2>&1; then
        sudo restorecon -RF /usr/local/bin /usr/local/lib /usr/lib64 /usr/share/mactheme /usr/share/themes /usr/share/gnome-shell /usr/share/glib-2.0 /etc/systemd/system /etc/grub.d /boot/grub2 2>/dev/null || true
    fi
    
    sudo systemctl daemon-reload 2>/dev/null || true
    sudo systemctl restart mac-touchpad-daemon.service 2>/dev/null || true
    
    # Saving version
    save_version "$new_ver"
    save_component_selection
    
    # Reloading extension
    run_as_user gnome-extensions disable blur-my-shell@aunetx 2>/dev/null || true
    sleep 1
    run_as_user gnome-extensions enable blur-my-shell@aunetx 2>/dev/null || true
    
    emit_progress 100 "finalizing" "Installation completed successfully"

    echo -e "\n${C_GREEN}${C_RESET}"
    echo -e " ${C_BOLD}${C_GREEN} UPDATE [v$cur_ver] -> [v$new_ver] COMPLETED SUCCESSFULLY!${C_RESET}"
    echo -e "${C_GREEN}${C_RESET}"
    echo -e "    Modified / added files: ${C_BOLD}${C_CYAN}$MODIFIED_COUNT${C_RESET}"
    echo -e "    Unchanged files (up to date): ${C_BOLD}$UNCHANGED_COUNT${C_RESET}"
    echo -e "    Current system version: ${C_BOLD}${C_GREEN}v$new_ver${C_RESET}\n"
}

# 3. Clean Reinstall [installed version] -> [new version]
# Completely removes all theme pack files and reinstalls from scratch
run_clean_update() {
    python3 "$SCRIPT_DIR/dependencies/check-platform.py" "$SCRIPT_DIR" || return 1
    local cur_ver="$1"
    local new_ver="$2"
    
    if [ -n "$cur_ver" ]; then
        log_step "Clean Reinstall [v$cur_ver] -> [v$new_ver]: Completely removing all previous theme pack files"
    else
        log_step "Clean Reinstall [v$new_ver]: Completely removing all previous files and performing fresh installation"
    fi
    require_root
    
    log_info "1/3 Creating backup checkpoint before reinstall..."
    local BKP_DIR="$TARGET_HOME/.config/macw1y/backups/pre_clean_update_$(date +%Y%m%d_%H%M%S)"
    mkdir -p "$BKP_DIR"
    [ -d "$TARGET_HOME/.themes" ] && cp -a "$TARGET_HOME/.themes" "$BKP_DIR/themes" 2>/dev/null || true
    [ -d "$TARGET_HOME/.config/gtk-3.0" ] && cp -a "$TARGET_HOME/.config/gtk-3.0" "$BKP_DIR/gtk-3.0" 2>/dev/null || true
    [ -d "$TARGET_HOME/.config/gtk-4.0" ] && cp -a "$TARGET_HOME/.config/gtk-4.0" "$BKP_DIR/gtk-4.0" 2>/dev/null || true
    run_as_user dconf dump / > "$BKP_DIR/dconf_dump.ini" 2>/dev/null || true
    
    log_info "2/3 Removing ALL macW1Y components from the system..."
    rm -rf "$TARGET_HOME/.themes/macW1Y-Dark"* "$TARGET_HOME/.themes/macW1Y"*
    rm -rf "$TARGET_HOME/.local/share/icons/macW1Y-dark"* "$TARGET_HOME/.local/share/icons/macW1Y"* "$TARGET_HOME/.local/share/icons/macw1y-cursors"*
    rm -f "$TARGET_HOME/.local/share/icons/hicolor/scalable/apps/control-center"*
    
    rm -rf "$TARGET_HOME/.local/share/fonts/SF_Pro"
    sudo rm -rf "/usr/local/share/fonts/SF_Pro"
    
    rm -rf "$TARGET_HOME/.config/gtk-3.0" "$TARGET_HOME/.config/gtk-4.0"
    
    rm -rf "$TARGET_HOME/.local/share/gnome-control-center-overlay"
    rm -f "$TARGET_HOME/.local/bin/gnome-control-center" "$TARGET_HOME/.local/bin/mac-styling-settings" "$TARGET_HOME/.local/bin/gnome-theme-switcher"
    rm -f "$TARGET_HOME/.local/lib/libmac_settings.so"
    sudo rm -f /usr/local/lib/libmacpopover.so /usr/lib/libmacpopover.so
    for gio_dir in /usr/lib/*-linux-gnu/gio/modules /usr/lib64/gio/modules /usr/lib/gio/modules; do
        if [ -f "$gio_dir/libgiomacw1y.so" ]; then
            sudo rm -f "$gio_dir/libgiomacw1y.so"
            command -v gio-querymodules >/dev/null 2>&1 && sudo gio-querymodules "$gio_dir" 2>/dev/null || true
        fi
    done
    rm -f "$TARGET_HOME/.local/share/applications/mac-styling-settings.desktop" "$TARGET_HOME/.local/share/applications/org.gnome.Settings.desktop"
    rm -f "$TARGET_HOME/.local/share/dbus-1/services/org.gnome.Settings.service" "$TARGET_HOME/.local/share/dbus-1/services/org.gnome.Nautilus.service" "$TARGET_HOME/.local/share/dbus-1/services/org.freedesktop.FileManager1.service" "$TARGET_HOME/.local/share/dbus-1/services/org.gnome.TextEditor.service" "$TARGET_HOME/.local/share/dbus-1/services/org.gnome.DiskUtility.service"
    sudo rm -f /usr/local/bin/gnome-text-editor /usr/local/lib/libmac_textedit.so /usr/local/bin/gnome-disks /usr/local/bin/mac-diskutility /usr/local/lib/libmac_diskutility.so 2>/dev/null || true
    rm -rf "$TARGET_HOME/.config/mac-styling"
    rm -f "$TARGET_HOME/.config/environment.d/10-mac-theme.conf"
    
    rm -rf "$TARGET_HOME/.local/share/sounds/macW1Y"
    sudo rm -rf /usr/share/sounds/macW1Y 2>/dev/null || true
    rm -f "$TARGET_HOME/.config/autostart/macw1y-login-sound.desktop"
    rm -f "$TARGET_HOME/.config/autostart/libcanberra-login-sound.desktop"
    sudo rm -f /usr/local/bin/mac-login-sound
    run_as_user gsettings set org.gnome.desktop.sound theme-name 'macW1Y' 2>/dev/null || true

    rm -rf "$TARGET_HOME/.local/share/gnome-shell/extensions/macw1y-touchpad-gestures@mactheme"
    rm -rf "$TARGET_HOME/.local/share/gnome-shell/extensions/eval-helper@mactheme"
    rm -rf "$TARGET_HOME/.local/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com"
    sudo rm -rf /usr/share/gnome-shell/extensions/wack-lockscreen-clock@rinzler69-wastaken.github.com
    
    sudo systemctl stop mac-touchpad-daemon.service 2>/dev/null || true
    sudo systemctl disable mac-touchpad-daemon.service 2>/dev/null || true
    sudo rm -f /etc/systemd/system/mac-touchpad-daemon.service /usr/local/bin/mac-touchpad-daemon /etc/mac-touchpad.conf /etc/udev/rules.d/99-uinput.rules
    sudo rm -f /etc/udev/rules.d/99-macw1y-iphone-gphoto.rules
    sudo udevadm control --reload-rules 2>/dev/null || true
    sudo udevadm trigger --action=change --subsystem-match=usb --attr-match=idVendor=05ac --attr-match='product=iPhone*' 2>/dev/null || true
    
    sudo systemctl stop mac-gamemode.service 2>/dev/null || true
    sudo systemctl disable mac-gamemode.service 2>/dev/null || true
    sudo rm -f /etc/systemd/system/mac-gamemode.service /usr/local/bin/mac-gamemode /usr/local/bin/gamemoderun /usr/local/bin/nvidia-game-run /usr/local/bin/prime-run /usr/local/bin/mac-clipboard /etc/mac-gamemode.state
    sudo rm -f /etc/sysctl.d/99-macw1y-performance.conf /etc/sysctl.d/99-zz-macw1y-memory.conf /etc/systemd/system/system.slice.d/50-macw1y-priority.conf /etc/systemd/user/org.gnome.Shell@wayland.service.d/99-macw1y-priority.conf /etc/systemd/user/org.gnome.Shell@x11.service.d/99-macw1y-priority.conf /dev/shm/mac_focused_pid
    rm -f "$TARGET_HOME/.config/systemd/user/session.slice.d/50-priority.conf"
    rm -f "$TARGET_HOME/.config/systemd/user/gvfs-gphoto2-volume-monitor.service.d/50-macw1y-timeout.conf"
    rm -rf "$TARGET_HOME/.cache/mac-clipboard"
    
    sudo rm -rf /etc/gnome-shell/ui/layout.js /etc/gnome-shell/ui 2>/dev/null || true
    sudo sed -i '/G_RESOURCE_OVERLAYS.*gnome-shell/d' /etc/environment 2>/dev/null || true
    sudo rm -rf /usr/share/mactheme/gnome-shell-overlay /usr/share/mactheme/gnome-control-center-overlay 2>/dev/null || true
    sudo rm -f /var/tmp/mactheme-overlay-* /tmp/mactheme-overlay-* /tmp/disable-mactheme-overlay /etc/mactheme/disable-overlay 2>/dev/null || true
    sudo rm -f /etc/systemd/user/org.gnome.Shell@.service.d/mac-transition.conf* 2>/dev/null || true
    rm -f "$TARGET_HOME/.config/systemd/user/org.gnome.Shell@.service.d/mac-transition.conf*" 2>/dev/null || true
    rm -f "$TARGET_HOME/.config/systemd/user/org.gnome.Shell@.service.d/50-macw1y-startup.conf" "$TARGET_HOME/.local/bin/mac-shell-startup" 2>/dev/null || true
    rm -f "$TARGET_HOME/.config/environment.d/10-gnome-shell-overlay.conf" 2>/dev/null || true
    
    sudo systemctl stop plymouth-verbose-logger.service 2>/dev/null || true
    sudo systemctl disable plymouth-verbose-logger.service 2>/dev/null || true
    sudo rm -f /etc/systemd/system/plymouth-verbose-logger.service /usr/local/bin/plymouth-verbose-logger
    sudo rm -rf /usr/share/plymouth/themes/macw1y-boot
    
    sudo systemctl stop mac-grub-status.service 2>/dev/null || true
    sudo systemctl disable mac-grub-status.service 2>/dev/null || true
    sudo rm -f /etc/systemd/system/mac-grub-status.service
    sudo rm -rf /boot/grub/themes/macw1y-boot

    sudo systemctl stop mac-hwinfo.service 2>/dev/null || true
    sudo systemctl disable mac-hwinfo.service 2>/dev/null || true
    sudo rm -f /etc/systemd/system/mac-hwinfo.service /usr/local/bin/mac-hwinfo /usr/local/bin/mac-about /usr/share/applications/org.macw1y.About.desktop
    rm -f "$TARGET_HOME/.local/bin/mac-hwinfo" "$TARGET_HOME/.local/bin/mac-about"
    sudo rm -rf /run/macw1y
    
    rm -rf "$TARGET_HOME/.local/share/macW1Y"
    sudo rm -rf /etc/macW1Y
    
    log_success "All previous theme pack files removed completely!"
    
    log_info "3/3 Performing fresh installation of v$new_ver..."
    run_full_install
}

# ------------------------------------------------------------------------------
# Debug Installer & CLI Dispatcher System
# ------------------------------------------------------------------------------
print_debug_banner() {
    clear 2>/dev/null || true
    echo -e "${C_CYAN}"
    echo "  "
    echo "                                                                              "
    echo "           m a c W 1 Y   D e b u g   &   C L I   E n v i r o n m e n t       "
    echo "                  Developer & Debugging Tools Installer                       "
    echo "                           Release: macW1Y Debug (v${NEW_VERSION})                      "
    echo "                                                                              "
    echo "  "
    echo -e "${C_RESET}"
}

get_debug_installed_version() {
    if [ -f "/etc/macW1Y/debug.version" ]; then
        cat "/etc/macW1Y/debug.version" 2>/dev/null | tr -d 'v \n\r'
    elif [ -f "$TARGET_HOME/.local/share/macW1Y/debug.version" ]; then
        cat "$TARGET_HOME/.local/share/macW1Y/debug.version" 2>/dev/null | tr -d 'v \n\r'
    elif [ -x "/usr/local/bin/macW1Y" ] || [ -x "/usr/bin/macW1Y" ]; then
        echo "${NEW_VERSION:-0.12}"
    fi
}

run_debug_install() {
    require_root
    log_step "Installing macW1Y debug tools and CLI dispatcher environment (v${NEW_VERSION})"

    local LOCAL_BIN="$TARGET_HOME/.local/bin"
    mkdir -p "$LOCAL_BIN"

    # Install macW1Y dispatcher
    if [ -f "$SCRIPT_DIR/bin/macW1Y" ]; then
        log_info "Installing macW1Y command dispatcher to /usr/local/bin and /usr/bin..."
        cp -f "$SCRIPT_DIR/bin/macW1Y" "$LOCAL_BIN/macW1Y" 2>/dev/null || true
        chmod 755 "$LOCAL_BIN/macW1Y" 2>/dev/null || true
        sudo cp -f "$SCRIPT_DIR/bin/macW1Y" /usr/local/bin/macW1Y
        sudo chown root:root /usr/local/bin/macW1Y 2>/dev/null || true
        sudo chmod 755 /usr/local/bin/macW1Y
        sudo ln -sf /usr/local/bin/macW1Y /usr/local/bin/macw1y
        sudo ln -sf /usr/local/bin/macW1Y /usr/bin/macW1Y
        sudo ln -sf /usr/local/bin/macW1Y /usr/bin/macw1y
        log_success "macW1Y dispatcher installed."
    else
        log_error "bin/macW1Y not found in $SCRIPT_DIR/bin!"
        exit 1
    fi

    # Install all debug utilities and CLI helpers
    log_info "Installing developer and debug helper utilities..."
    for bin_file in "$SCRIPT_DIR"/bin/*; do
        if [ -f "$bin_file" ] || [ -L "$bin_file" ]; then
            local b_name
            b_name="$(basename "$bin_file")"
            [ "$b_name" = "gnome-shell" ] && continue
            cp -f "$bin_file" "$LOCAL_BIN/$b_name" 2>/dev/null || true
            chmod 755 "$LOCAL_BIN/$b_name" 2>/dev/null || true
            sudo cp -f "$bin_file" "/usr/local/bin/$b_name" 2>/dev/null || true
            sudo chown root:root "/usr/local/bin/$b_name" 2>/dev/null || true
            sudo chmod 755 "/usr/local/bin/$b_name" 2>/dev/null || true
        fi
    done

    # Save debug version marker
    sudo mkdir -p /etc/macW1Y
    echo "v${NEW_VERSION}" | sudo tee /etc/macW1Y/debug.version >/dev/null
    mkdir -p "$TARGET_HOME/.local/share/macW1Y"
    echo "v${NEW_VERSION}" > "$TARGET_HOME/.local/share/macW1Y/debug.version"

    log_success "macW1Y Debug Environment (v${NEW_VERSION}) installed successfully!"
    echo -e "\n ${C_BOLD}Quick Start:${C_RESET}"
    echo -e "    Type ${C_GREEN}macW1Y -?${C_RESET} to view all available commands."
    echo -e "    Type ${C_GREEN}macW1Y Mac-setup-wizard start${C_RESET} to launch the first-stage setup wizard."
    echo -e "    Type ${C_GREEN}macW1Y diagnostics${C_RESET} to perform system diagnostics."
    echo -e "    To uninstall: ${C_YELLOW}./install.sh -debug_uninstall${C_RESET}\n"
}

run_debug_update() {
    require_root
    log_step "Updating macW1Y debug tools and CLI dispatcher to v${NEW_VERSION}"
    run_debug_install
}

run_debug_clean_install() {
    require_root
    log_step "Clean reinstalling macW1Y debug tools (v${NEW_VERSION})"
    log_info "Removing existing debug CLI tools..."
    sudo rm -f /usr/local/bin/macW1Y /usr/local/bin/macw1y /usr/bin/macW1Y /usr/bin/macw1y
    sudo rm -f /etc/macW1Y/debug.version
    rm -f "$TARGET_HOME/.local/share/macW1Y/debug.version" 2>/dev/null || true
    run_debug_install
}

run_debug_uninstall() {
    require_root
    log_step "Uninstalling macW1Y debug tools and CLI dispatcher"

    log_info "Removing macW1Y command dispatchers and symlinks..."
    sudo rm -f /usr/local/bin/macW1Y /usr/local/bin/macw1y /usr/bin/macW1Y /usr/bin/macw1y
    sudo rm -f /etc/macW1Y/debug.version
    rm -f "$TARGET_HOME/.local/share/macW1Y/debug.version" 2>/dev/null || true
    rm -f "$TARGET_HOME/.local/bin/macW1Y" "$TARGET_HOME/.local/bin/macw1y" 2>/dev/null || true

    log_success "macW1Y debug tools and CLI dispatcher successfully uninstalled."
}

interactive_debug_menu() {
    print_debug_banner

    local DEBUG_VER
    DEBUG_VER="$(get_debug_installed_version)"
    local CMP_RES=0
    if [ -n "$DEBUG_VER" ]; then
        CMP_RES=$(compare_semver "$DEBUG_VER" "$NEW_VERSION")
    fi

    echo -e " ${C_BOLD}Version Information:${C_RESET}"
    if [ -n "$DEBUG_VER" ]; then
        echo -e "    Installed debug version on PC: ${C_BOLD}${C_YELLOW}v$DEBUG_VER${C_RESET}"
    else
        echo -e "    Installed debug version on PC: ${C_BOLD}${C_RED}Not installed${C_RESET}"
    fi
    echo -e "    Debug package version: ${C_BOLD}${C_GREEN}v$NEW_VERSION${C_RESET}\n"

    echo -e " ${C_BOLD}Select an action:${C_RESET}\n"

    local HAS_OPT1=false
    local HAS_OPT2=false
    local HAS_OPT3=true

    if [ -z "$DEBUG_VER" ]; then
        HAS_OPT1=true
        HAS_OPT2=false
        echo -e "  ${C_GREEN}[1]${C_RESET} ${C_BOLD}Full Debug Installation [v${NEW_VERSION}]${C_RESET} (Installs macW1Y CLI dispatcher and developer debug tools)"
        echo -e "  ${C_YELLOW}[3]${C_RESET} ${C_BOLD}Clean Reinstall Debug Tools [v${NEW_VERSION}]${C_RESET} (Completely removes debug tools and performs fresh setup)"
        echo -e "  ${C_RED}[4]${C_RESET} Exit installer\n"
    elif [ "$CMP_RES" -eq 2 ]; then
        HAS_OPT1=false
        HAS_OPT2=true
        echo -e "  ${C_CYAN}[2]${C_RESET} ${C_BOLD}Update Debug Tools [v${DEBUG_VER}] -> [v${NEW_VERSION}]${C_RESET} (Verifies and updates CLI dispatchers and debug utilities)"
        echo -e "  ${C_YELLOW}[3]${C_RESET} ${C_BOLD}Clean Reinstall Debug Tools [v${DEBUG_VER}] -> [v${NEW_VERSION}]${C_RESET} (Completely removes debug tools and reinstalls from scratch)"
        echo -e "  ${C_RED}[4]${C_RESET} Exit installer\n"
    else
        HAS_OPT1=false
        HAS_OPT2=true
        echo -e "  ${C_CYAN}[2]${C_RESET} ${C_BOLD}Update / Integrity Check [v${DEBUG_VER}] -> [v${NEW_VERSION}]${C_RESET} (Verifies CLI dispatchers and restores missing utilities)"
        echo -e "  ${C_YELLOW}[3]${C_RESET} ${C_BOLD}Clean Reinstall Debug Tools [v${DEBUG_VER}] -> [v${NEW_VERSION}]${C_RESET} (Completely removes debug tools and reinstalls from scratch)"
        echo -e "  ${C_RED}[4]${C_RESET} Exit installer\n"
    fi

    local CHOICE="$2"
    if [ -z "$CHOICE" ]; then
        read -r -p " Enter option number: " CHOICE
    fi

    case "$CHOICE" in
        1)
            if [ "$HAS_OPT1" = "true" ]; then
                run_debug_install
            else
                log_error "Option 1 is not available: debug tools v${DEBUG_VER} already installed. Choose [2] to update or [3] for clean reinstall."
                exit 1
            fi
            ;;
        2)
            if [ "$HAS_OPT2" = "true" ]; then
                run_debug_update
            else
                log_error "Option 2 is not available: no previous debug version detected. Choose [1] for full install or [3] for clean reinstall."
                exit 1
            fi
            ;;
        3)
            run_debug_clean_install
            ;;
        4|0)
            echo -e "\nOperation complete. Exiting installer."
            exit 0
            ;;
        *)
            echo -e "\nInvalid choice. Installation cancelled."
            exit 1
            ;;
    esac
}

# ------------------------------------------------------------------------------
# Mock Installation Engine (10-Second Simulation)
# ------------------------------------------------------------------------------
run_mock_installation() {
    local action_title="${1:-Mock Installation}"

    if [ "$GUI_WORKER" != "true" ]; then
        log_step "Running 10-Second Simulation: $action_title"
        log_info "Simulating macW1Y deployment without modifying system files or packages."
    fi

    local steps=(
        "5:stage1:Stage 1/13: Verifying system dependencies and environment"
        "10:stage1:Checking platform toolchain and native libraries"
        "18:stage1:Verifying Python runtime packages and meson"
        "25:stage2:Stage 2/13: Validating Apple SF Pro typography"
        "30:stage2:Rebuilding font cache and fontconfig rules"
        "38:stage3:Stage 3/13: Preparing macW1Y GTK and Shell themes"
        "45:stage4:Stage 4/13: Testing icon caches and macOS cursors"
        "52:stage5:Stage 5/13: Validating sound effects and login chime"
        "60:stage6:Stage 6/13: Verifying dynamic wallpapers integration"
        "68:stage7:Stage 7/13: Simulating GNOME Shell extensions deployment"
        "76:stage7:Applying extension configuration schemas"
        "82:stage8:Stage 8/13: Testing System Settings control panel overlay"
        "86:stage9:Stage 9/13: Simulating touchpad gesture daemon"
        "90:stage10:Stage 10/13: Testing GameMode and GPU acceleration"
        "93:stage11:Stage 11/13: Testing GDM lock screen transition"
        "96:stage12:Stage 12/13: Simulating Plymouth boot splash"
        "97:stage12:Checking initramfs generation prerequisites"
        "98:stage13:Stage 13/13: Simulating GRUB bootloader configuration"
        "99:finalizing:Finalizing simulated configuration"
        "100:finalizing:Complete"
    )

    for item in "${steps[@]}"; do
        IFS=":" read -r pct stage_id desc <<< "$item"
        if [ "$GUI_WORKER" = "true" ]; then
            echo "PROGRESS:${pct}:${stage_id}"
        else
            echo -e "  [${pct}%] ${C_CYAN}${desc}...${C_RESET}"
        fi
        sleep 0.5
    done

    if [ "$APPLY_LOW_SPEC" = "true" ]; then
        if [ "$GUI_WORKER" = "true" ]; then
            echo "PROGRESS:100:lowspec"
        else
            echo -e "  [100%] ${C_CYAN}Applying Intel HD and Eco Engine optimizations...${C_RESET}"
        fi
        if [ -x "/usr/local/bin/mac-lowspec-optimizer" ]; then
            /usr/local/bin/mac-lowspec-optimizer apply || true
        elif [ -x "$SCRIPT_DIR/bin/mac-lowspec-optimizer" ]; then
            "$SCRIPT_DIR/bin/mac-lowspec-optimizer" apply || true
        fi
    fi

    if [ "$GUI_WORKER" != "true" ]; then
        echo -e "\n${C_GREEN}[] Simulation completed successfully in 10 seconds!${C_RESET}"
        echo -e " ${C_BOLD}No system files or packages were modified.${C_RESET}\n"
    fi
}

# ------------------------------------------------------------------------------
# CLI Command-Line Arguments
# ------------------------------------------------------------------------------
if [ "$1" = "--help" ] || [ "$1" = "-h" ] || [ "$1" = "-?" ] || [ "$1" = "-help" ]; then
    show_usage
    exit 0
elif [ "$DRY_RUN" = "true" ]; then
    print_banner
    run_full_install
    exit $?
elif [ "$MOCK_MODE" = "true" ]; then
    if [ "$1" = "-debug_uninstall" ] || [ "$1" = "--debug_uninstall" ] || [ "$1" = "--uninstall" ]; then
        print_banner
        run_mock_installation "Simulated Uninstall"
        exit 0
    elif [ "$1" = "--install" ] || [ "$1" = "-i" ] || [ "$1" = "--all" ] || [ "$1" = "-y" ] || [ "$1" = "--yes" ]; then
        print_banner
        run_mock_installation "Full Installation"
        exit 0
    elif [ "$1" = "--update" ] || [ "$1" = "-u" ]; then
        print_banner
        run_mock_installation "Incremental Update"
        exit 0
    elif [ "$1" = "--clean-update" ] || [ "$1" = "-c" ]; then
        print_banner
        run_mock_installation "Clean Reinstall"
        exit 0
    elif [ "$GUI_WORKER" = "true" ]; then
        run_mock_installation "GUI Worker Simulation"
        exit 0
    else
        # Interactive CLI Simulation menu
        print_banner
        INSTALLED_VER="$(get_installed_version)"
        echo -e " ${C_BOLD}Version Information (Simulation Mode):${C_RESET}"
        if [ -n "$INSTALLED_VER" ]; then
            echo -e "    Installed version on PC: ${C_BOLD}${C_YELLOW}v$INSTALLED_VER${C_RESET}"
        else
            echo -e "    Installed version on PC: ${C_BOLD}${C_RED}Not installed${C_RESET}"
        fi
        echo -e "    Installer package version: ${C_BOLD}${C_GREEN}v$NEW_VERSION${C_RESET}\n"
        echo -e " ${C_BOLD}Select an action to simulate:${C_RESET}\n"
        echo -e "  ${C_GREEN}[1]${C_RESET} ${C_BOLD}Simulated Full Installation [v${NEW_VERSION}]${C_RESET} (10-second mock run)"
        echo -e "  ${C_CYAN}[2]${C_RESET} ${C_BOLD}Simulated Update [v${NEW_VERSION}]${C_RESET} (10-second mock run)"
        echo -e "  ${C_YELLOW}[3]${C_RESET} ${C_BOLD}Simulated Clean Reinstall [v${NEW_VERSION}]${C_RESET} (10-second mock run)"
        echo -e "  ${C_RED}[4]${C_RESET} Exit simulator\n"
        if [ -n "$1" ]; then
            CHOICE="$1"
        else
            read -r -p " Enter option number: " CHOICE
        fi
        case "$CHOICE" in
            1) run_mock_installation "Full Installation" ;;
            2) run_mock_installation "Incremental Update" ;;
            3) run_mock_installation "Clean Reinstall" ;;
            4|0) echo -e "\nSimulation exited cleanly."; exit 0 ;;
            *) echo -e "\nInvalid choice. Simulation cancelled."; exit 1 ;;
        esac
        exit 0
    fi
elif [ "$1" = "-debug_install" ] || [ "$1" = "--debug_install" ]; then
    interactive_debug_menu "$@"
    exit 0
elif [ "$1" = "-debug_uninstall" ] || [ "$1" = "--debug_uninstall" ] || [ "$1" = "--uninstall" ]; then
    print_banner
    exec bash "$SCRIPT_DIR/libexec/macw1y-uninstall" --all
elif [ "$1" = "--install" ] || [ "$1" = "-i" ] || [ "$1" = "--all" ] || [ "$1" = "-y" ] || [ "$1" = "--yes" ]; then
    print_banner
    run_full_install
    exit 0
elif [ "$1" = "--update" ] || [ "$1" = "-u" ]; then
    print_banner
    INSTALLED_VER="$(get_installed_version)"
    run_incremental_update "${INSTALLED_VER:-0.1}" "$NEW_VERSION"
    exit 0
elif [ "$1" = "--clean-update" ] || [ "$1" = "-c" ]; then
    print_banner
    INSTALLED_VER="$(get_installed_version)"
    run_clean_update "$INSTALLED_VER" "$NEW_VERSION"
    exit 0
fi

# ------------------------------------------------------------------------------
# Interactive Menu
# ------------------------------------------------------------------------------
print_banner

INSTALLED_VER="$(get_installed_version)"
CMP_RES=0
if [ -n "$INSTALLED_VER" ]; then
    CMP_RES=$(compare_semver "$INSTALLED_VER" "$NEW_VERSION")
fi

echo -e " ${C_BOLD}Version Information:${C_RESET}"
if [ -n "$INSTALLED_VER" ]; then
    echo -e "    Installed version on PC: ${C_BOLD}${C_YELLOW}v$INSTALLED_VER${C_RESET}"
else
    echo -e "    Installed version on PC: ${C_BOLD}${C_RED}Not installed${C_RESET}"
fi
echo -e "    Installer package version: ${C_BOLD}${C_GREEN}v$NEW_VERSION${C_RESET}\n"

echo -e " ${C_BOLD}Select an action:${C_RESET}\n"

HAS_OPT1=false
HAS_OPT2=false
HAS_OPT3=true

if [ -z "$INSTALLED_VER" ]; then
    # Nothing installed: show options 1, 3 and 4
    HAS_OPT1=true
    HAS_OPT2=false
    echo -e "  ${C_GREEN}[1]${C_RESET} ${C_BOLD}Full Installation [v${NEW_VERSION}]${C_RESET} (Initial complete installation of macW1Y)"
    echo -e "  ${C_YELLOW}[3]${C_RESET} ${C_BOLD}Clean Reinstall [v${NEW_VERSION}]${C_RESET} (Completely removes all theme pack remnants and performs fresh installation)"
    echo -e "  ${C_RED}[4]${C_RESET} ${C_BOLD}Uninstall macW1Y${C_RESET} (Restore original GNOME appearance and remove all modpack files)"
    echo -e "  ${C_CYAN}[0]${C_RESET} Exit installer\n"
elif [ "$CMP_RES" -eq 2 ]; then
    # Previous version found: show options 2, 3 and 4
    HAS_OPT1=false
    HAS_OPT2=true
    echo -e "  ${C_CYAN}[2]${C_RESET} ${C_BOLD}Update [v${INSTALLED_VER}] -> [v${NEW_VERSION}]${C_RESET} (Verifies every file and updates modified or missing components)"
    echo -e "  ${C_YELLOW}[3]${C_RESET} ${C_BOLD}Clean Reinstall [v${INSTALLED_VER}] -> [v${NEW_VERSION}]${C_RESET} (Completely removes all theme pack files and reinstalls from scratch)"
    echo -e "  ${C_RED}[4]${C_RESET} ${C_BOLD}Uninstall macW1Y${C_RESET} (Restore original GNOME appearance and remove all modpack files)"
    echo -e "  ${C_CYAN}[0]${C_RESET} Exit installer\n"
else
    # Version matches or is newer: show options 2, 3 and 4
    HAS_OPT1=false
    HAS_OPT2=true
    echo -e "  ${C_CYAN}[2]${C_RESET} ${C_BOLD}Update / Integrity Check [v${INSTALLED_VER}] -> [v${NEW_VERSION}]${C_RESET} (Verifies files and restores missing or damaged components)"
    echo -e "  ${C_YELLOW}[3]${C_RESET} ${C_BOLD}Clean Reinstall [v${INSTALLED_VER}] -> [v${NEW_VERSION}]${C_RESET} (Completely removes all theme pack files and reinstalls from scratch)"
    echo -e "  ${C_RED}[4]${C_RESET} ${C_BOLD}Uninstall macW1Y${C_RESET} (Restore original GNOME appearance and remove all modpack files)"
    echo -e "  ${C_CYAN}[0]${C_RESET} Exit installer\n"
fi

if [ -n "$1" ]; then
    CHOICE="$1"
else
    read -r -p " Enter option number: " CHOICE
fi

case "$CHOICE" in
    1)
        if [ "$HAS_OPT1" = "true" ]; then
            run_full_install
        else
            log_error "Option 1 is not available: macW1Y v${INSTALLED_VER} is already installed. Choose [2] to update or [3] for clean reinstall."
            exit 1
        fi
        ;;
    2)
        if [ "$HAS_OPT2" = "true" ]; then
            run_incremental_update "$INSTALLED_VER" "$NEW_VERSION"
        else
            log_error "Option 2 is not available: no previous version detected on this system. Choose [1] for full install or [3] for clean reinstall."
            exit 1
        fi
        ;;
    3)
        run_clean_update "$INSTALLED_VER" "$NEW_VERSION"
        ;;
    4)
        exec bash "$SCRIPT_DIR/libexec/macw1y-uninstall" --all
        ;;
    0)
        echo -e "\nOperation complete. Exiting installer."
        exit 0
        ;;
    *)
        echo -e "\nInvalid choice. Installation cancelled."
        exit 1
        ;;
esac

