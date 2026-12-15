# Privacy Policy – DriveSync (`gdrive-sync-linux`)

*Last updated: December 2026*

## 1. Overview

**DriveSync** is a local desktop application for Linux that provides a graphical user interface for synchronizing local folders with Google Drive using `rclone`.

DriveSync is designed with a strict **local-first, zero-telemetry** architecture.

## 2. Data Collection & Telemetry

- **No developer servers:** DriveSync does not run any backend servers and does not transmit any user data, files, metadata, usage statistics, or crash reports to the developer or any third party.
- **No analytics or tracking:** DriveSync contains no analytics, advertising, or tracking SDKs.

## 3. How Google User Data Is Used

When you connect your Google account via `rclone`, DriveSync accesses the Google Drive API (`https://www.googleapis.com/auth/drive`) **exclusively from your local machine** to perform the actions you explicitly configure:

- **Storage quota:** Reading your available and used Google Drive storage space to display the storage bar in the app.
- **Folder listing:** Listing folders in your Google Drive so you can choose sync targets.
- **File synchronization:** Uploading, downloading, or bidirectionally synchronizing files between the local folders and Google Drive folders you select.

All communication occurs **directly between your computer and Google's official API servers** over encrypted HTTPS connections.

## 4. Data Storage & Security

- **App configuration** (folder paths, sync directions, UI preferences) is stored exclusively locally at `~/.config/gdrive-sync-linux/config.json`.
- **OAuth credentials and tokens** are managed and stored exclusively locally by `rclone` at `~/.config/rclone/rclone.conf`.
- DriveSync does **not** share, transfer, or sell Google user data to any third parties.

## 5. Revoking Access & Deleting Local Data

You remain in full control of your data at all times:

1. **Revoke Google access:** Visit [Google Account Permissions](https://myaccount.google.com/permissions) and remove access for **DriveSync** (or your personal OAuth app).
2. **Delete local credentials:** Run `rclone config delete gdrive` (or delete `~/.config/rclone/rclone.conf`).
3. **Delete local app settings:** Remove `~/.config/gdrive-sync-linux/`.

## 6. Contact

For questions regarding privacy or this application, please open an issue in the repository:  
https://github.com/JustRisu/gdrive-sync-linux
