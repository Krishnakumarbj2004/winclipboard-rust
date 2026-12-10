#!/usr/bin/env bash
set -eu
uuid=winclip@local.desktop
if ! gnome-extensions info "$uuid" >/dev/null 2>&1; then
    notify-send 'WinClip' 'Log out and back in to register WinClip, then enable the extension.' || true; exit 1
fi
if ! gnome-extensions list --enabled | grep -Fxq "$uuid"; then
    gnome-extensions enable "$uuid" >/dev/null 2>&1 || true
fi
for i in {1..10}; do
    if gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Extensions/WinClip --method org.gnome.Shell.Extensions.WinClip.Open >/dev/null 2>&1; then exit 0; fi
    sleep .2
done
notify-send 'WinClip' 'Could not open the extension. Check GNOME Extensions or log out and back in.' || true
exit 1
