# SPDX-License-Identifier: AGPL-3.0-only
"""Explicit media roles and stable identities for unmanaged intent candidates.

This classifier is not proof of playback. Callers must independently verify a
live, uncorked, unmuted RUNNING stream and its trusted process identity, observe
a fresh edge with stable evidence, and honor the call/ownership guards.
"""


def unmanaged_role(stream):
    if not isinstance(stream, dict):
        return None
    properties = stream.get('properties')
    if not isinstance(properties, dict):
        return None
    role = properties.get('media.role')
    if not isinstance(role, str):
        return None
    role = role.lower()
    if role == 'movie':
        role = 'video'
    return role if role in ('music', 'video', 'game') else None


def _decimal(value, minimum, maximum):
    if isinstance(value, str):
        if not 0 < len(value) <= 20 or not value.isascii() or not value.isdecimal():
            return None
        value = int(value)
    if type(value) is not int or not minimum <= value <= maximum:
        return None
    return str(value)


def unmanaged_key(stream, trusted_pid):
    """Stable identity for the independently verified stream (not a PID hint)."""
    role = unmanaged_role(stream)
    if role is None:
        return None
    serial = _decimal(stream['properties'].get('object.serial'), 1, 2**64-1)
    index = _decimal(stream.get('index'), 0, 2**32-1)
    pid = _decimal(trusted_pid, 1, 2**31-1)
    if serial is None or index is None or pid is None:
        return None
    return ('stream', serial, pid, role)
