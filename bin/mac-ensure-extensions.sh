#!/bin/bash
# mac-ensure-extensions.sh - Self-healing watchdog on session startup
# Wait for GNOME Shell session and D-Bus readiness (up to 15s)
for i in {1..30}; do
    if gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.freedesktop.DBus.Peer.Ping >/dev/null 2>&1; then
        break
    fi
    sleep 0.5
done

gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell disable-extension-version-validation true

CURRENT=$(gsettings get org.gnome.shell.extensions.user-theme name 2>/dev/null | tr -d "'")
if [ -z "$CURRENT" ] || [ "$CURRENT" = "''" ]; then
    gsettings set org.gnome.shell.extensions.user-theme name 'macW1Y-Dark'
fi

# Ensure wallpaper is applied across all distros (Arch/CachyOS, Fedora, Debian, Mint)
DEFAULT_WP="/usr/share/backgrounds/GoldenGate_Day.jpg"
if [ -f "$DEFAULT_WP" ]; then
    CUR_URI=$(gsettings get org.gnome.desktop.background picture-uri 2>/dev/null | tr -d "'")
    CUR_URI_DARK=$(gsettings get org.gnome.desktop.background picture-uri-dark 2>/dev/null | tr -d "'")
    CUR_OPTS=$(gsettings get org.gnome.desktop.background picture-options 2>/dev/null | tr -d "'")
    CUR_PATH="${CUR_URI#file://}"
    CUR_DARK_PATH="${CUR_URI_DARK#file://}"
    if [ -z "$CUR_URI" ] || [ ! -f "$CUR_PATH" ]; then
        gsettings set org.gnome.desktop.background picture-uri "file://$DEFAULT_WP" 2>/dev/null || true
    fi
    if [ -z "$CUR_URI_DARK" ] || [ ! -f "$CUR_DARK_PATH" ]; then
        gsettings set org.gnome.desktop.background picture-uri-dark "file://$DEFAULT_WP" 2>/dev/null || true
    fi
    if [ -z "$CUR_OPTS" ] || [ "$CUR_OPTS" = "none" ]; then
        gsettings set org.gnome.desktop.background picture-options 'zoom' 2>/dev/null || true
    fi
fi

REQUIRED_EXTENSIONS=(
    "user-theme@gnome-shell-extensions.gcampax.github.com"
    "ubuntu-appindicators@ubuntu.com"
    "compiz-alike-magic-lamp-effect@hermes83.github.com"
    "Rounded_Corners@lennart-k"
    "macw1y-touchpad-gestures@mactheme"
    "desktop-widgets@r3nhick"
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
)

for ext in "${REQUIRED_EXTENSIONS[@]}"; do
    staged_update="$HOME/.local/share/gnome-shell/extension-updates/$ext"
    if [ -e "$staged_update" ]; then
        rm -rf "$staged_update" 2>/dev/null || true
    fi
done

for ext_dir in "$HOME/.local/share/gnome-shell/extensions"/*; do
    if [ -d "$ext_dir/schemas" ]; then
        if [ ! -f "$ext_dir/schemas/gschemas.compiled" ] || find "$ext_dir/schemas" -name '*.gschema.xml' -newer "$ext_dir/schemas/gschemas.compiled" | grep -q .; then
            glib-compile-schemas "$ext_dir/schemas" 2>/dev/null || true
        fi
    fi
done
# Extensions are enabled persistently by the installer. Do not enable them
# one by one from autostart: that creates a visible cascade of panel, glass,
# dock and desktop actors after GNOME Shell has already started drawing.

# Do not call `gnome-extensions` during session startup. Those D-Bus calls can
# block while GNOME Shell is still initializing and add 20+ seconds to login.
# The installer persists the unwanted-extension state; repair is intentionally
# left to an explicit maintenance run instead of the autostart path.

# One-shot post-update migration after Plymouth boot update (runs inside user D-Bus session)
POST_UPD_FLAG="$HOME/.cache/macw1y/post-update-pending"
if [ -f "$POST_UPD_FLAG" ]; then
    rm -f "$POST_UPD_FLAG" 2>/dev/null || true
    # Migrate Dock favorites to new native macW1Y apps
    _favs="$(gsettings get org.gnome.shell favorite-apps 2>/dev/null || true)"
    _new_favs="$(printf '%s' "$_favs" | sed \
        -e "s/'org\.gnome\.SystemMonitor\.desktop'/'org.macw1y.ActivityMonitor.desktop'/" \
        -e "s/'net\.nokyan\.Resources\.desktop'/'org.macw1y.ActivityMonitor.desktop'/" \
        -e "s/'org\.gnome\.clocks\.desktop'/'org.macw1y.Clock.desktop'/" \
        -e "s/'org\.gnome\.Calculator\.desktop'/'org.macw1y.Calculator.desktop'/" \
        -e "s/'thunderbird\.desktop'/'org.macw1y.Mail.desktop'/" \
        -e "s/'thunderbird_thunderbird\.desktop'/'org.macw1y.Mail.desktop'/" \
        -e "s/'org\.mozilla\.Thunderbird\.desktop'/'org.macw1y.Mail.desktop'/" \
        -e "s/'org\.mozilla\.thunderbird\.desktop'/'org.macw1y.Mail.desktop'/")"
    if [ -n "$_favs" ] && [ "$_favs" != "$_new_favs" ]; then
        gsettings set org.gnome.shell favorite-apps "$_new_favs" 2>/dev/null || true
    fi
    # Disable GNOME built-in edge-tiling so Sequoia split-tiling is the single tiling UI
    gsettings set org.gnome.mutter edge-tiling false 2>/dev/null || true
    # Ensure Super+Alt+Escape Force Quit keybinding exists without clobbering custom shortcuts
    python3 -c "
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
    # Enable updated user systemd services/timers
    systemctl --user daemon-reload 2>/dev/null || true
    for _u in macw1y-sound-daemon.service macw1y-update-check.timer; do
        [ -f "$HOME/.config/systemd/user/$_u" ] && systemctl --user enable --now "$_u" 2>/dev/null || true
    done
    # Refresh applications & Tahoe icon cache in background
    (
        [ -x /usr/local/bin/mac-sync-applications ] && /usr/local/bin/mac-sync-applications 2>/dev/null || true
        [ -x /usr/local/bin/mac-tahoe-look ] && /usr/local/bin/mac-tahoe-look 2>/dev/null || true
    ) >/dev/null 2>&1 &
fi

# Ensure bookmarks and favorite-apps in background so startup dock does not flicker/rebuild Trash twice
(
    if [ -x /usr/local/bin/mac-generate-bookmarks.sh ]; then
        /usr/local/bin/mac-generate-bookmarks.sh "$(id -un)" "$HOME" 2>/dev/null || true
    fi
    if [ -x /usr/local/bin/mac-sanitize-favorites.sh ]; then
        /usr/local/bin/mac-sanitize-favorites.sh --login 2>/dev/null || true
    fi
) >/dev/null 2>&1 &
