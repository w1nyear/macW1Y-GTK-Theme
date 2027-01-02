// SPDX-License-Identifier: GPL-3.0-or-later
// In full screen the menu bar is hidden and turns black only while the pointer
// at the top edge holds it open. Everything that changes the look of the bar
// asks here, so that its picture on a sliding desktop stays as the desktop has it.

let revealed = false;
const listeners = new Set();

export function isRevealed() {
    return revealed;
}

export function setRevealed(value) {
    if (revealed === value)
        return;
    revealed = value;
    for (const callback of listeners)
        callback();
}

export function onChange(callback) {
    listeners.add(callback);
    return () => listeners.delete(callback);
}
