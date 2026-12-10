# WinClip — Rust edition (v1.3.0 beta)

A Rust clipboard-history engine with a native GNOME Shell integration layer, desktop launcher and the original Windows-style clipboard icon. The popup, styles, shortcuts, image rendering and virtual-keyboard integration are retained from WinClip v3. Not affiliated with Microsoft. The panel is inspired by Windows 11, not a pixel-identical copy.

## Install on Fedora (GNOME, Wayland or X11)

Requires GNOME Shell 51 and a Rust toolchain (Rust 1.74 or newer; current stable recommended). Fedora build prerequisites:

```bash
sudo dnf install rust cargo gcc
```

Extract the ZIP, open a terminal inside `WinClip-Rust`, and run:

```bash
bash install.sh
```

Do not use sudo. The installer targets GNOME Shell 51 only. This edition is not yet live-tested. Cargo downloads dependencies on the first build; runtime is completely offline. The installer compiles the Rust executable before replacing the existing extension. It uses the original UUID and pinned JSON storage, so no migration or uninstall is necessary. If `gnome-extensions enable` fails because GNOME hasn't registered a new extension, log out and log in, then run:

```bash
gnome-extensions enable winclip@local.desktop
```

Search for **WinClip** in the app grid or use **Super+V** (the Windows-logo key). The installer removes only Win+V from GNOME's notification tray binding and retains other bindings (typically Win+M). It saves and restores the previous binding on uninstall if it has not changed. Other extensions or custom shortcuts can conflict; disable those manually if needed. If GNOME reports an error, see the troubleshooting section.

## Features and behavior

- Ctrl+C / Ctrl+X work normally, Win+V opens history, Ctrl+V pastes current clipboard.
- Click an item or use arrows and Enter; Esc or click outside dismisses. A virtual keyboard attempts Ctrl+V in the previously focused window, or Ctrl+Shift+V in recognized terminal applications. If target focus changed or a modifier remains held, it does not inject keys. You can always use the app's own Paste command after selection.
- Last 25 entries, maximum 4 MiB combined data per item, duplicate detection, oldest unpinned eviction. Clear all removes unpinned history, not the current system clipboard. Pin/Unpin/Delete per item. All pinned means new copies are not added to history until space is freed.
- Plain text and Unicode; when HTML is offered, retain it alongside text within the size cap. Normal selection pastes plain text; the HTML action restores HTML alone (target app must support it). Supported image MIME types: PNG, JPEG, BMP. File-copy targets and unknown formats are ignored. Image thumbnails use GNOME's icon renderer.
- Light/dark theme follows GNOME's color scheme. Popup near mouse, clamped to current monitor. Custom app-grid icon.
- History is session-only except pinned items (`~/.local/share/winclip/pinned.json` by default, private file permissions). Clipboard is captured when the extension is enabled, including the initial clipboard. No network, no cloud sync, no Microsoft account. Password-manager hints are ignored when exposed, but secrets copied without a hint may still appear. Pinned data is not encrypted. No capture or popup while locked; GNOME extension lifecycle may still clear unpinned items on lock depending on shell configuration.
- Not a full Windows emoji/GIF/symbol picker, cross-device clipboard or Windows Settings integration. No exact caret tracking or Fluent/Mica rendering. Cut files are not retained. Auto-paste behavior varies by app and input configuration.

## Disable / uninstall

```bash
gnome-extensions disable winclip@local.desktop
bash ~/.local/share/winclip-app/uninstall.sh
# Or to remove pinned data too:
# bash ~/.local/share/winclip-app/uninstall.sh --purge
```

Paths change if XDG_DATA_HOME is customized. Uninstall restores the saved tray shortcut unless changed separately. Disable alone does not restore the shortcut.

## Troubleshooting / manual integration checks

```bash
gnome-shell --version
gnome-extensions info winclip@local.desktop
journalctl --user -b --no-pager | grep -iE 'winclip|winclip@local.desktop' | tail -50
```

1. Copy three different strings in a text editor; Win+V should list newest first.
2. Arrow down, Enter; the earlier string should paste into the editor. If not, press Ctrl+V manually. Try a browser and terminal as well.
3. Copy a small screenshot; confirm its thumbnail and paste into an image editor.
4. Pin an item; clear all; the pinned item should remain. Delete it; verify removal.
5. Pin another item, log out/in; verify that only pinned history is restored (plus current clipboard if any).
6. Switch GNOME color scheme, reopen panel. Search for WinClip in app grid; verify icon and launch.
7. Lock screen and confirm no history UI is available. Uninstall and confirm notification shortcut restored.

To turn off key injection (selecting still restores the clipboard):

```bash
gsettings --schemadir "${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/winclip@local.desktop/schemas" set org.gnome.shell.extensions.winclip auto-paste false
```

## Architecture

- `src/lib.rs`: Rust history engine, MIME policy, size limits, SHA-256 deduplication, validation and private atomic JSON persistence.
- `src/main.rs`: Rust child-process service with newline-delimited JSON over private stdin/stdout pipes. No TCP listener and no clipboard data in command-line arguments.
- `extension/bridge.js`: asynchronous transport and UI projection of Rust-managed history. It does not implement history rules.
- `extension/extension.js`: native GNOME Shell popup, global shortcut, clipboard ownership, lock-screen checks and virtual input. GNOME Shell loads JavaScript (GJS) extensions, not Rust binaries, so this integration layer is intentionally retained to preserve Wayland functionality and the exact v3 interface.
- `extension/stylesheet.css` and `extension/clipboard.svg`: unchanged from v3.

The Rust worker starts when the extension is enabled and stops when it is disabled. Ordinary copy/cut/paste shortcuts remain managed by the desktop and applications. Pinned entries use the existing v3 `pinned.json` format. Unpinned history remains session-only. Validation is stricter for malformed base64, and a truncated preview no longer splits a Unicode surrogate pair; these do not change ordinary clipboard behaviour.

## Build and developer tests

```bash
cargo test
cargo build --release
python3 tests/core_protocol.py target/release/winclip-core
# Requires Node.js (development only):
node --test tests/*.test.js
# Requires GLib development utilities:
glib-compile-schemas --strict --dry-run extension/schemas
```

GitHub Actions runs these checks automatically on pushes and pull requests. The first successful Cargo build generates `Cargo.lock`; commit it for reproducible application builds. This archive does not contain a precompiled binary or a generated lockfile.

### Validation status

13 simulated JavaScript paste/bridge tests passed in the build environment. Twenty Rust unit tests and a subprocess integration test are provided, but were not executed because Rust/Cargo and access to the Rust package registry were unavailable. GNOME Shell 51, GJS and GLib schema compilation were also unavailable. The existing v3 UI and paste integration are preserved but live behavior on Fedora must be checked using the manual checklist above. See `TEST-RESULTS.txt` for details.

## Public repository

Upload the contents of `WinClip-Rust` (including `.github` and `.gitignore`) to the repository root. Keep the release labelled beta until Cargo and live GNOME tests pass. Do not commit `target/`, generated schemas, local clipboard history, or personal information. Choose and add an appropriate open-source license before publishing. WinClip is independent and is not affiliated with Microsoft.
