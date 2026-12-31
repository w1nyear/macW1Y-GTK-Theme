# AirPods Native (GNOME extension)

Menu for AirPods: battery, listening modes, sound and handoff status.
Source and backend: https://github.com/Redm00use/airpods-native (AGPL-3.0).

The menu needs the services from that repository. The macW1Y installer copies
the extension for everyone, but enables it only when
`airpods-native-observer.service` is installed for the user. Without the services
the AirPods menu built into macW1Y is used.
