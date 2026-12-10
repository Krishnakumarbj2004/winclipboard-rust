#!/usr/bin/env bash
set -euo pipefail
base=${XDG_DATA_HOME:-$HOME/.local/share}; cfg=${XDG_CONFIG_HOME:-$HOME/.config}/winclip
uuid=winclip@local.desktop
gnome-extensions disable "$uuid" 2>/dev/null || true
if [[ -f "$cfg/tray-original" && -f "$cfg/tray-installed" ]]; then
    current=$(gsettings get org.gnome.shell.keybindings toggle-message-tray)
    if [[ "$current" == "$(cat "$cfg/tray-installed")" ]]; then gsettings set org.gnome.shell.keybindings toggle-message-tray "$(cat "$cfg/tray-original")"; else echo 'Tray shortcuts changed since install; leaving them untouched.'; fi
fi
rm -rf -- "$base/gnome-shell/extensions/$uuid" "$base/winclip-app" "$cfg"
rm -f -- "$base/applications/winclip.desktop" "$base/icons/hicolor/scalable/apps/winclip.svg"
if [[ ${1:-} == --purge ]]; then rm -rf -- "$base/winclip"; fi
echo 'Uninstalled. Pinned data retained unless --purge was supplied.'
