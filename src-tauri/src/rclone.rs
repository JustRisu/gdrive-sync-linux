use crate::config::{verify_mount_safety, SyncFolder, SyncMode};
use serde::{Deserialize, Serialize};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RcloneEnvStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub remotes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveQuota {
    pub total: u64,
    pub used: u64,
    pub free: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOutcome {
    pub success: bool,
    pub message: String,
    pub initialized_bisync: bool,
}

pub async fn check_rclone_env() -> RcloneEnvStatus {
    let ver_out = Command::new("rclone").arg("version").output().await;
    let Ok(out) = ver_out else {
        return RcloneEnvStatus {
            installed: false,
            version: None,
            remotes: Vec::new(),
        };
    };

    if !out.status.success() {
        return RcloneEnvStatus {
            installed: false,
            version: None,
            remotes: Vec::new(),
        };
    }

    let version = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .map(|s| s.trim().to_string());

    let remotes = match Command::new("rclone").arg("listremotes").output().await {
        Ok(ro) if ro.status.success() => String::from_utf8_lossy(&ro.stdout)
            .lines()
            .map(|l| l.trim().trim_end_matches(':').to_string())
            .filter(|l| !l.is_empty())
            .collect(),
        _ => Vec::new(),
    };

    RcloneEnvStatus {
        installed: true,
        version,
        remotes,
    }
}

pub async fn get_drive_quota(remote: &str) -> Result<DriveQuota, String> {
    if remote.trim().is_empty() {
        return Err("Kein rclone-Remote konfiguriert".to_string());
    }
    let out = Command::new("rclone")
        .args(["about", &format!("{remote}:"), "--json"])
        .output()
        .await
        .map_err(|e| format!("rclone konnte nicht gestartet werden: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Speicherplatz-Abfrage fehlgeschlagen: {}", err.trim()));
    }

    let val: serde_json::Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("Ungültige JSON-Antwort von rclone: {e}"))?;

    Ok(DriveQuota {
        total: val.get("total").and_then(|v| v.as_u64()).unwrap_or(0),
        used: val.get("used").and_then(|v| v.as_u64()).unwrap_or(0),
        free: val.get("free").and_then(|v| v.as_u64()).unwrap_or(0),
    })
}

pub async fn list_remote_dirs(remote: &str, path: &str) -> Result<Vec<String>, String> {
    let clean_path = path.trim().trim_matches('/');
    let target = if clean_path.is_empty() {
        format!("{remote}:")
    } else {
        format!("{remote}:{clean_path}")
    };

    let out = Command::new("rclone")
        .args(["lsf", "--dirs-only", &target])
        .output()
        .await
        .map_err(|e| format!("rclone Fehler: {e}"))?;

    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }

    let dirs = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().trim_end_matches('/').to_string())
        .filter(|l| !l.is_empty())
        .collect();

    Ok(dirs)
}

/// Extracts transfer percentage (0..=100) from an `rclone --stats-one-line` status line.
pub fn parse_rclone_percent(line: &str) -> Option<u8> {
    for token in line.split(|c: char| c.is_whitespace() || c == ',') {
        if let Some(num) = token.strip_suffix('%') {
            if let Ok(val) = num.parse::<u8>() {
                return Some(val.min(100));
            }
        }
    }
    None
}

/// Counts regular files directly or recursively in a directory, stopping early once `limit` is exceeded.
fn count_files_up_to(dir: &str, limit: usize) -> usize {
    let mut count = 0;
    let mut stack = vec![std::path::PathBuf::from(dir)];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(current) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_dir() {
                stack.push(entry.path());
            } else if ft.is_file() {
                count += 1;
                if count > limit {
                    return count;
                }
            }
        }
    }
    count
}

/// Extracts the lock file path from an `rclone bisync` "prior lock file found: <path>" error.
fn extract_stale_lock_path(line: &str) -> Option<String> {
    let marker = "prior lock file found:";
    let idx = line.find(marker)?;
    let path = line[idx + marker.len()..].trim();
    if path.ends_with(".lck") && !path.is_empty() {
        Some(path.to_string())
    } else {
        None
    }
}

pub async fn run_folder_sync<F>(
    remote: &str,
    folder: &SyncFolder,
    mut on_line: F,
) -> SyncOutcome
where
    F: FnMut(String, Option<u8>),
{
    let local_expanded = match verify_mount_safety(&folder.local_path) {
        Ok(p) => p,
        Err(err) => {
            return SyncOutcome {
                success: false,
                message: err,
                initialized_bisync: folder.bisync_initialized,
            };
        }
    };

    let remote_clean = folder.remote_path.trim().trim_matches('/');
    let remote_spec = format!("{remote}:{remote_clean}");

    let mut args: Vec<String> = Vec::new();
    let mut needs_resync = false;

    let local_file_count = count_files_up_to(&local_expanded, 6);

    match folder.mode {
        SyncMode::PcToDrive => {
            args.push(if folder.propagate_delete { "sync" } else { "copy" }.to_string());
            args.push(local_expanded);
            args.push(remote_spec);
        }
        SyncMode::DriveToPc => {
            args.push(if folder.propagate_delete { "sync" } else { "copy" }.to_string());
            args.push(remote_spec);
            args.push(local_expanded);
        }
        SyncMode::Bidirectional => {
            // Ensure remote folder exists before bisync so first-run doesn't fail
            if !remote_clean.is_empty() {
                let _ = Command::new("rclone")
                    .args(["mkdir", &remote_spec])
                    .output()
                    .await;
            }
            args.push("bisync".to_string());
            args.push(local_expanded);
            args.push(remote_spec);
            args.push("--resilient".to_string());
            args.push("--recover".to_string());
            args.push("--max-lock".to_string());
            args.push("15m".to_string());
            if !folder.bisync_initialized {
                args.push("--resync".to_string());
                needs_resync = true;
            }
        }
    }

    args.extend([
        "--color".to_string(),
        "NEVER".to_string(),
        "--stats=1s".to_string(),
        "--stats-one-line".to_string(),
        "--verbose=1".to_string(),
        "--exclude".to_string(),
        ".kDrive-cache/**".to_string(),
        "--exclude".to_string(),
        ".DS_Store".to_string(),
    ]);

    for attempt in 0..2 {
        let child = Command::new("rclone")
            .args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();

        let mut child = match child {
            Ok(c) => c,
            Err(e) => {
                return SyncOutcome {
                    success: false,
                    message: format!("Konnte rclone nicht starten: {e}"),
                    initialized_bisync: folder.bisync_initialized,
                }
            }
        };

        let mut last_err_line = String::new();
        let mut stale_lock: Option<String> = None;
        let mut all_files_changed = false;

        if let Some(stderr) = child.stderr.take() {
            let mut reader = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim().to_string();
                if !trimmed.is_empty() {
                    if let Some(lck) = extract_stale_lock_path(&trimmed) {
                        stale_lock = Some(lck);
                    }
                    if trimmed.contains("all files were changed") {
                        all_files_changed = true;
                    }
                    if trimmed.contains("ERROR") || trimmed.contains("Failed") {
                        last_err_line = trimmed.clone();
                    }
                    let pct = parse_rclone_percent(&trimmed);
                    on_line(trimmed, pct);
                }
            }
        }

        match child.wait().await {
            Ok(status) if status.success() => {
                return SyncOutcome {
                    success: true,
                    message: format!("{} erfolgreich synchronisiert", folder.name),
                    initialized_bisync: folder.bisync_initialized || needs_resync,
                };
            }
            Ok(status) => {
                // Auto-recover once from a stale bisync lock or small-folder "all files were changed" guard
                if attempt == 0 {
                    if let Some(lck_path) = stale_lock {
                        if std::fs::remove_file(&lck_path).is_ok() {
                            on_line("Verwaiste Lock-Datei bereinigt, starte Sync erneut…".to_string(), None);
                            continue;
                        }
                    }
                    if all_files_changed && local_file_count <= 5 && !args.iter().any(|a| a == "--force") {
                        args.push("--force".to_string());
                        on_line("Kleiner Ordner vollständig geändert, wiederhole Sync mit --force…".to_string(), None);
                        continue;
                    }
                }
                return SyncOutcome {
                    success: false,
                    message: if last_err_line.is_empty() {
                        format!("rclone beendet mit Code {:?}", status.code())
                    } else {
                        last_err_line
                    },
                    initialized_bisync: folder.bisync_initialized,
                };
            }
            Err(e) => {
                return SyncOutcome {
                    success: false,
                    message: format!("Fehler beim Warten auf rclone: {e}"),
                    initialized_bisync: folder.bisync_initialized,
                };
            }
        }
    }

    SyncOutcome {
        success: false,
        message: "Sync abgebrochen".to_string(),
        initialized_bisync: folder.bisync_initialized,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rclone_stats_percent() {
        let line = "2026/12/15 20:55:00 INFO  :  123.4 MiB / 400 MiB, 31%, 14.2 MiB/s, ETA 19s";
        assert_eq!(parse_rclone_percent(line), Some(31));
        assert_eq!(parse_rclone_percent("INFO: Starting sync"), None);
    }

    #[test]
    fn extracts_stale_lock_from_bisync_notice() {
        let line = "2026/12/15 21:45:44 NOTICE: Failed to bisync: prior lock file found: /tmp/test..gdrive.lck";
        assert_eq!(
            extract_stale_lock_path(line),
            Some("/tmp/test..gdrive.lck".to_string())
        );
    }
}
