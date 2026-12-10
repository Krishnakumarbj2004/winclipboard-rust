#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
[[ $EUID != 0 ]] || { echo 'Run as your normal desktop user, not root.'; exit 1; }
for c in gnome-shell gnome-extensions glib-compile-schemas gsettings gdbus python3; do command -v "$c" >/dev/null || { echo "Missing $c; install Fedora GNOME packages first."; exit 1; }; done
version=$(gnome-shell --version | grep -oE '[0-9]+' | head -1)
[[ $version =~ ^51$ ]] || { echo "GNOME $version is outside the declared compatibility range."; exit 1; }
if ! command -v cargo >/dev/null; then
  echo 'Rust/Cargo is required to build WinClip. On Fedora: sudo dnf install rust cargo gcc'
  exit 1
fi
# Build before changing the installed extension or desktop settings.
cargo build --release
base=${XDG_DATA_HOME:-$HOME/.local/share}; cfg=${XDG_CONFIG_HOME:-$HOME/.config}/winclip; uuid=winclip@local.desktop
ext="$base/gnome-shell/extensions/$uuid"; app="$base/applications/winclip.desktop"; lib="$base/winclip-app"; icon="$base/icons/hicolor/scalable/apps/winclip.svg"
umask 077
mkdir -p "$cfg" "$base/gnome-shell/extensions" "$base/applications" "$lib" "$(dirname "$icon")"
# Compile before modifying desktop settings.
glib-compile-schemas --strict extension/schemas
if [[ -d "$ext" ]]; then gnome-extensions disable "$uuid" >/dev/null 2>&1 || true; fi
mkdir -p "$ext"; cp -R extension/. "$ext/"
install -m 755 target/release/winclip-core "$ext/winclip-core"
rm -f "$ext/history.js"
GSETTINGS_SCHEMA_DIR="$ext/schemas" gsettings set org.gnome.shell.extensions.winclip winclip-open-history "['<Super>v']"
GSETTINGS_SCHEMA_DIR="$ext/schemas" gsettings set org.gnome.shell.extensions.winclip auto-paste true
install -m 644 extension/clipboard.svg "$icon"
install -m 755 launch.sh "$lib/launch.sh"
install -m 755 uninstall.sh "$lib/uninstall.sh"
python3 - "$app" "$lib/launch.sh" "$icon" <<'PY'
import sys
from pathlib import Path
path, launch, icon=sys.argv[1:]
# Desktop Exec values require quoting and escaping independently from shell syntax.
quoted='"'+launch.replace('\\','\\\\\\\\').replace('"','\\\\"').replace('`','\\\\`').replace('$','\\\\$').replace('%','%%')+'"'
Path(path).write_text(f'[Desktop Entry]\nName=WinClip\nComment=Windows-style clipboard history (Win+V)\nExec={quoted}\nIcon=winclip\nTerminal=false\nType=Application\nCategories=Utility;\nKeywords=clipboard;history;paste;windows;\nStartupNotify=false\n')
PY
# Preserve other tray accelerators and backup original settings once.
python3 - "$cfg" <<'PY'
import ast, subprocess, sys
from pathlib import Path
p=Path(sys.argv[1]); schema='org.gnome.shell.keybindings'; key='toggle-message-tray'
old=subprocess.check_output(['gsettings','get',schema,key],text=True).strip()
values=ast.literal_eval(old.removeprefix('@as ')); new=[v for v in values if v.lower() not in ('<super>v','<mod4>v','<meta>v')]
if not (p/'tray-original').exists(): (p/'tray-original').write_text(old)
subprocess.run(['gsettings','set',schema,key,str(new)],check=True)
(p/'tray-installed').write_text(subprocess.check_output(['gsettings','get',schema,key],text=True).strip())
PY
if command -v update-desktop-database >/dev/null; then update-desktop-database "$base/applications" || true; fi
# A fresh extension may not be registered until the next GNOME login.
if gnome-extensions enable "$uuid" 2>/dev/null; then
  echo 'Installed WinClip Rust v4. Log out and back in to reload the updated GNOME JavaScript.'
else
  echo 'Installed. Log out and back in, then run: gnome-extensions enable winclip@local.desktop'
fi
printf 'Uninstall: bash %q\n' "$lib/uninstall.sh"
