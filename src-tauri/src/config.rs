use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SyncMode {
    PcToDrive,
    DriveToPc,
    Bidirectional,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncFolder {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub local_path: String,
    pub remote_path: String,
    pub mode: SyncMode,
    pub propagate_delete: bool,
    pub enabled: bool,
    #[serde(default)]
    pub last_sync: Option<String>,
    #[serde(default)]
    pub last_status: String,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub bisync_initialized: bool,
}

fn default_language() -> String {
    "en".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub remote_name: String,
    pub interval_minutes: u64,
    pub theme: String,
    #[serde(default = "default_language")]
    pub language: String,
    pub autostart: bool,
    pub paused: bool,
    pub folders: Vec<SyncFolder>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            remote_name: "gdrive".to_string(),
            interval_minutes: 10,
            theme: "light".to_string(),
            language: default_language(),
            autostart: false,
            paused: false,
            folders: Vec::new(),
        }
    }
}

pub fn config_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("gdrive-sync-linux")
}

pub fn config_path() -> PathBuf {
    config_dir().join("config.json")
}

pub fn load_config() -> AppConfig {
    let path = config_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(cfg) = serde_json::from_str::<AppConfig>(&content) {
            return cfg;
        }
    }
    AppConfig::default()
}

pub fn save_config(cfg: &AppConfig) -> Result<(), String> {
    let dir = config_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Konnte Config-Ordner nicht erstellen: {e}"))?;
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Konnte Config nicht serialisieren: {e}"))?;
    fs::write(config_path(), json)
        .map_err(|e| format!("Konnte Config nicht speichern: {e}"))?;
    Ok(())
}

pub fn set_linux_autostart(enabled: bool) -> Result<(), String> {
    let autostart_dir = dirs::config_dir()
        .ok_or_else(|| "Konnte ~/.config nicht finden".to_string())?
        .join("autostart");
    let desktop_file = autostart_dir.join("gdrive-sync-linux.desktop");

    if !enabled {
        if desktop_file.exists() {
            fs::remove_file(&desktop_file)
                .map_err(|e| format!("Konnte Autostart-Eintrag nicht entfernen: {e}"))?;
        }
        return Ok(());
    }

    fs::create_dir_all(&autostart_dir)
        .map_err(|e| format!("Konnte Autostart-Ordner nicht erstellen: {e}"))?;

    let exe = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "gdrive-sync-linux".to_string());

    let content = format!(
        "[Desktop Entry]\nType=Application\nName=DriveSync\nComment=Google Drive Sync for Linux\nExec=\"{exe}\" --minimized\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"
    );

    fs::write(&desktop_file, content)
        .map_err(|e| format!("Konnte Autostart-Datei nicht schreiben: {e}"))?;
    Ok(())
}

/// Expands a leading `~` or `~/` to the current user's home directory.
pub fn expand_tilde(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed == "~" {
        return dirs::home_dir()
            .map(|h| h.display().to_string())
            .unwrap_or_else(|| trimmed.to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest).display().to_string();
        }
    }
    trimmed.to_string()
}

/// Checks if a path under /mnt or /media appears to be mounted before syncing.
pub fn verify_mount_safety(local_path: &str) -> Result<String, String> {
    let expanded = expand_tilde(local_path);
    let p = Path::new(&expanded);
    if !p.exists() {
        return Err(format!("Lokaler Ordner existiert nicht: {expanded}"));
    }
    if !p.is_dir() {
        return Err(format!("Pfad ist kein Ordner: {expanded}"));
    }

    // Extra safety for external/secondary mounts under /mnt/<mount> or /media/<user>/<mount>
    if expanded.starts_with("/mnt/") || expanded.starts_with("/media/") {
        if let Ok(mounts) = fs::read_to_string("/proc/mounts") {
            let is_mounted = mounts.lines().any(|line| {
                let mut parts = line.split_whitespace();
                let _dev = parts.next();
                if let Some(mp) = parts.next() {
                    mp != "/" && (expanded == mp || expanded.starts_with(&format!("{mp}/")))
                } else {
                    false
                }
            });
            if !is_mounted {
                return Err(format!(
                    "Sicherheitsstopp: Laufwerk für '{expanded}' ist aktuell nicht eingehängt."
                ));
            }
        }
    }

    Ok(expanded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_tilde_prefix() {
        let out = expand_tilde("~/Documents");
        assert!(!out.starts_with("~/"));
        assert!(out.ends_with("Documents"));
        assert_eq!(expand_tilde("/tmp/test"), "/tmp/test");
    }

    #[test]
    fn rejects_missing_directory() {
        let res = verify_mount_safety("/nonexistent_drivesync_test_dir_12345");
        assert!(res.is_err());
    }

    #[test]
    fn default_config_is_clean() {
        let cfg = AppConfig::default();
        assert_eq!(cfg.remote_name, "gdrive");
        assert!(cfg.folders.is_empty());
        assert!(!cfg.paused);
    }
}
