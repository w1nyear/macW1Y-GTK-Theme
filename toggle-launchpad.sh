#!/usr/bin/env bash
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Extensions/EvalHelper --method org.gnome.Shell.Extensions.EvalHelper.ToggleLaunchpad >/dev/null 2>&1
