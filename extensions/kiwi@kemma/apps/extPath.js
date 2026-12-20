import GLib from 'gi://GLib';

export function resolveExtPath(uuid, subpath = '') {
    const userBase = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'share', 'gnome-shell', 'extensions', uuid]);
    const sysBase = GLib.build_filenamev(['/usr', 'share', 'gnome-shell', 'extensions', uuid]);
    const base = GLib.file_test(userBase, GLib.FileTest.IS_DIR) ? userBase : sysBase;
    return subpath ? GLib.build_filenamev([base, ...subpath.split('/')]) : base;
}

export function resolveExtUri(uuid, subpath = '') {
    return 'file://' + resolveExtPath(uuid, subpath);
}

export function resolveStylingFile(filename) {
    const userFile = GLib.build_filenamev([GLib.get_user_config_dir(), 'mac-styling', filename]);
    if (GLib.file_test(userFile, GLib.FileTest.EXISTS))
        return userFile;
    return GLib.build_filenamev(['/usr', 'share', 'mactheme', 'config', 'mac-styling', filename]);
}
