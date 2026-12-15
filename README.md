<p align="center">
  <img src="assets/logo.png" alt="DriveSync Logo" width="96" />
</p>

# DriveSync (`gdrive-sync-linux`)

A lightweight, native **Google Drive Sync GUI for Linux** built with **Tauri v2 (Rust)** and powered by **`rclone`**.

## Features

- **Per-Folder Sync Modes:**
  - **PC → Drive** (`Backup` via `rclone copy` so local cleanup won't delete cloud backups, or `Mirror` via `rclone sync`)
  - **Drive → PC** (`Backup` or `Mirror`)
  - **Bidirectional** (`rclone bisync` with `--resilient --recover`)
- **Native Linux System Tray** (KDE Plasma / StatusNotifierItem compatible) with Close-to-Tray background scheduling
- **Mount Safety Guard:** Skips syncing folders on unmounted external drives (`/mnt/...`, `/media/...`) to prevent accidental deletions
- **Google Drive Studio UI:** Light & Dark mode, English & German language switcher, live sync progress, Drive subfolder browser, storage quota bar, and activity log
- **Privacy First:** All user configuration lives strictly in `~/.config/gdrive-sync-linux/config.json` and `rclone`'s local config. See [PRIVACY.md](PRIVACY.md) for details.

## Prerequisites (Linux / Arch / CachyOS)

```bash
sudo pacman -S --needed rust rclone nodejs npm webkit2gtk-4.1 gtk3 libayatana-appindicator
```

Connect your Google Drive remote once via `rclone`:

```bash
rclone config
# New remote -> name: gdrive -> Storage: drive -> follow browser OAuth
```

## Development

```bash
npm install
npm run tauri dev
```

## Production Build

```bash
npm run tauri build
```
