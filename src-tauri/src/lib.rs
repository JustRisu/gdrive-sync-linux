mod config;
mod rclone;
mod tray;

use chrono::Local;
use config::{load_config, save_config, set_linux_autostart, AppConfig, SyncFolder, SyncMode};
use rclone::{check_rclone_env, get_drive_quota, list_remote_dirs, run_folder_sync, DriveQuota, RcloneEnvStatus};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub time: String,
    pub level: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProgressPayload {
    pub syncing: bool,
    pub active_folder_id: Option<String>,
    pub active_folder_name: Option<String>,
    pub progress_percent: u8,
    pub status_line: String,
}

pub struct AppState {
    pub config: Mutex<AppConfig>,
    pub logs: Mutex<Vec<LogEntry>>,
    pub syncing: Mutex<bool>,
}

impl AppState {
    fn new() -> Self {
        Self {
            config: Mutex::new(load_config()),
            logs: Mutex::new(Vec::new()),
            syncing: Mutex::new(false),
        }
    }
}

async fn push_log(app: &AppHandle, state: &AppState, level: &str, msg: impl Into<String>) {
    let entry = LogEntry {
        time: Local::now().format("%H:%M:%S").to_string(),
        level: level.to_string(),
        message: msg.into(),
    };
    {
        let mut logs = state.logs.lock().await;
        logs.insert(0, entry.clone());
        if logs.len() > 80 {
            logs.truncate(80);
        }
    }
    let _ = app.emit("sync-log", entry);
}

pub async fn toggle_pause_internal(app: AppHandle, state: Arc<AppState>) {
    let cfg = {
        let mut cfg = state.config.lock().await;
        cfg.paused = !cfg.paused;
        let _ = save_config(&cfg);
        cfg.clone()
    };
    let _ = app.emit("config-updated", cfg.clone());
    push_log(
        &app,
        &state,
        if cfg.paused { "warn" } else { "ok" },
        if cfg.paused {
            "Alle Syncs pausiert"
        } else {
            "Sync fortgesetzt"
        },
    )
    .await;
}

pub async fn perform_sync_batch(app: AppHandle, state: Arc<AppState>, only_folder_id: Option<String>) {
    {
        let mut is_syncing = state.syncing.lock().await;
        if *is_syncing {
            return;
        }
        *is_syncing = true;
    }

    let (remote, folders_to_run) = {
        let cfg = state.config.lock().await;
        if cfg.paused && only_folder_id.is_none() {
            let mut is_syncing = state.syncing.lock().await;
            *is_syncing = false;
            return;
        }
        let list: Vec<SyncFolder> = cfg
            .folders
            .iter()
            .filter(|f| match &only_folder_id {
                Some(id) => &f.id == id,
                None => f.enabled,
            })
            .cloned()
            .collect();
        (cfg.remote_name.clone(), list)
    };

    if folders_to_run.is_empty() {
        let mut is_syncing = state.syncing.lock().await;
        *is_syncing = false;
        let _ = app.emit(
            "sync-progress",
            SyncProgressPayload {
                syncing: false,
                active_folder_id: None,
                active_folder_name: None,
                progress_percent: 0,
                status_line: "Keine aktiven Ordner konfiguriert".to_string(),
            },
        );
        return;
    }

    let total = folders_to_run.len();
    push_log(&app, &state, "info", format!("Starte Sync für {total} Ordner…")).await;

    for (idx, folder) in folders_to_run.iter().enumerate() {
        // Clear any previous error immediately when a sync/resync begins
        {
            let mut cfg = state.config.lock().await;
            if let Some(target) = cfg.folders.iter_mut().find(|f| f.id == folder.id) {
                if target.last_error.is_some() || target.last_status == "error" {
                    target.last_error = None;
                    target.last_status = "syncing".to_string();
                    let _ = save_config(&cfg);
                    let _ = app.emit("config-updated", cfg.clone());
                }
            }
        }

        let base_pct = ((idx * 100) / total) as u8;
        let _ = app.emit(
            "sync-progress",
            SyncProgressPayload {
                syncing: true,
                active_folder_id: Some(folder.id.clone()),
                active_folder_name: Some(folder.name.clone()),
                progress_percent: base_pct.max(8),
                status_line: format!("Synchronisiere {}…", folder.name),
            },
        );

        let app_clone = app.clone();
        let fid = folder.id.clone();
        let fname = folder.name.clone();
        let outcome = run_folder_sync(&remote, folder, move |line, pct| {
            let folder_pct = pct.unwrap_or(50) as usize;
            let overall = ((idx * 100 + folder_pct) / total).clamp(5, 99) as u8;
            let _ = app_clone.emit(
                "sync-progress",
                SyncProgressPayload {
                    syncing: true,
                    active_folder_id: Some(fid.clone()),
                    active_folder_name: Some(fname.clone()),
                    progress_percent: overall,
                    status_line: line,
                },
            );
        })
        .await;

        let now_str = Local::now().format("%H:%M").to_string();
        {
            let mut cfg = state.config.lock().await;
            if let Some(target) = cfg.folders.iter_mut().find(|f| f.id == folder.id) {
                target.last_sync = Some(now_str);
                target.bisync_initialized = outcome.initialized_bisync;
                if outcome.success {
                    target.last_status = "ok".to_string();
                    target.last_error = None;
                } else {
                    target.last_status = "error".to_string();
                    target.last_error = Some(outcome.message.clone());
                }
            }
            let _ = save_config(&cfg);
            let _ = app.emit("config-updated", cfg.clone());
        }

        if outcome.success {
            push_log(&app, &state, "ok", outcome.message).await;
        } else {
            let err_msg = format!("{}: {}", folder.name, outcome.message);
            push_log(&app, &state, "error", err_msg.clone()).await;
            let _ = app
                .notification()
                .builder()
                .title("DriveSync – Sync-Fehler")
                .body(&err_msg)
                .show();
        }
    }

    {
        let mut is_syncing = state.syncing.lock().await;
        *is_syncing = false;
    }

    let _ = app.emit(
        "sync-progress",
        SyncProgressPayload {
            syncing: false,
            active_folder_id: None,
            active_folder_name: None,
            progress_percent: 100,
            status_line: "Synchronisation abgeschlossen".to_string(),
        },
    );
}

#[tauri::command]
async fn get_config(state: State<'_, Arc<AppState>>) -> Result<AppConfig, String> {
    Ok(state.config.lock().await.clone())
}

#[tauri::command]
async fn get_logs(state: State<'_, Arc<AppState>>) -> Result<Vec<LogEntry>, String> {
    Ok(state.logs.lock().await.clone())
}

#[tauri::command]
async fn check_rclone() -> Result<RcloneEnvStatus, String> {
    Ok(check_rclone_env().await)
}

#[tauri::command]
async fn get_quota(state: State<'_, Arc<AppState>>) -> Result<DriveQuota, String> {
    let remote = state.config.lock().await.remote_name.clone();
    get_drive_quota(&remote).await
}

#[tauri::command]
async fn list_drive_folders(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<Vec<String>, String> {
    let remote = state.config.lock().await.remote_name.clone();
    list_remote_dirs(&remote, &path).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddFolderInput {
    name: String,
    icon: String,
    local_path: String,
    remote_path: String,
    mode: SyncMode,
    propagate_delete: bool,
}

#[tauri::command]
async fn add_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    input: AddFolderInput,
) -> Result<AppConfig, String> {
    let folder = SyncFolder {
        id: Uuid::new_v4().to_string(),
        name: input.name.trim().to_string(),
        icon: if input.icon.is_empty() { "folder".to_string() } else { input.icon },
        local_path: input.local_path.trim().to_string(),
        remote_path: input.remote_path.trim().trim_matches('/').to_string(),
        propagate_delete: if input.mode == SyncMode::Bidirectional { true } else { input.propagate_delete },
        mode: input.mode,
        enabled: true,
        last_sync: None,
        last_status: "idle".to_string(),
        last_error: None,
        bisync_initialized: false,
    };

    let cfg = {
        let mut cfg = state.config.lock().await;
        cfg.folders.push(folder.clone());
        save_config(&cfg)?;
        cfg.clone()
    };

    push_log(&app, &state, "ok", format!("Ordner „{}“ hinzugefügt", folder.name)).await;
    Ok(cfg)
}

#[tauri::command]
async fn update_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    mode: Option<SyncMode>,
    propagate_delete: Option<bool>,
    enabled: Option<bool>,
) -> Result<AppConfig, String> {
    let cfg = {
        let mut cfg = state.config.lock().await;
        if let Some(f) = cfg.folders.iter_mut().find(|x| x.id == id) {
            if let Some(m) = mode {
                if f.mode != m {
                    f.bisync_initialized = false;
                }
                if m == SyncMode::Bidirectional {
                    f.propagate_delete = true;
                }
                f.mode = m;
            }
            if let Some(pd) = propagate_delete {
                if f.mode != SyncMode::Bidirectional {
                    f.propagate_delete = pd;
                }
            }
            if let Some(en) = enabled {
                f.enabled = en;
            }
        }
        save_config(&cfg)?;
        cfg.clone()
    };
    let _ = app.emit("config-updated", cfg.clone());
    Ok(cfg)
}

#[tauri::command]
async fn remove_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<AppConfig, String> {
    let (cfg, removed_name) = {
        let mut cfg = state.config.lock().await;
        let name = cfg.folders.iter().find(|f| f.id == id).map(|f| f.name.clone());
        cfg.folders.retain(|f| f.id != id);
        save_config(&cfg)?;
        (cfg.clone(), name)
    };
    if let Some(n) = removed_name {
        push_log(&app, &state, "warn", format!("Ordner „{n}“ entfernt (Dateien bleiben erhalten)")).await;
    }
    Ok(cfg)
}

#[tauri::command]
async fn update_settings(
    state: State<'_, Arc<AppState>>,
    remote_name: Option<String>,
    interval_minutes: Option<u64>,
    theme: Option<String>,
    language: Option<String>,
    paused: Option<bool>,
    autostart: Option<bool>,
) -> Result<AppConfig, String> {
    let mut cfg = state.config.lock().await;
    if let Some(r) = remote_name {
        cfg.remote_name = r.trim().trim_end_matches(':').to_string();
    }
    if let Some(i) = interval_minutes {
        cfg.interval_minutes = i.clamp(1, 1440);
    }
    if let Some(t) = theme {
        cfg.theme = t;
    }
    if let Some(l) = language {
        cfg.language = l;
    }
    if let Some(p) = paused {
        cfg.paused = p;
    }
    if let Some(a) = autostart {
        set_linux_autostart(a)?;
        cfg.autostart = a;
    }
    save_config(&cfg)?;
    Ok(cfg.clone())
}

#[tauri::command]
async fn sync_all_now(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let st = Arc::clone(&state);
    tokio::spawn(async move {
        perform_sync_batch(app, st, None).await;
    });
    Ok(())
}

#[tauri::command]
async fn sync_folder_now(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<(), String> {
    let st = Arc::clone(&state);
    tokio::spawn(async move {
        perform_sync_batch(app, st, Some(id)).await;
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let state = Arc::new(AppState::new());
    let bg_state = Arc::clone(&state);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state)
        .setup(move |app| {
            tray::setup_tray(app.handle())?;

            // Start minimized if launched via autostart --minimized
            if std::env::args().any(|a| a == "--minimized") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }

            // Background periodic sync scheduler
            let app_handle = app.handle().clone();
            let sched_state = Arc::clone(&bg_state);
            tauri::async_runtime::spawn(async move {
                loop {
                    let mins = {
                        let cfg = sched_state.config.lock().await;
                        cfg.interval_minutes.max(1)
                    };
                    tokio::time::sleep(std::time::Duration::from_secs(mins * 60)).await;
                    perform_sync_batch(app_handle.clone(), Arc::clone(&sched_state), None).await;
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // Close-to-tray so background sync stays alive in KDE Plasma tray
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            get_logs,
            check_rclone,
            get_quota,
            list_drive_folders,
            add_folder,
            update_folder,
            remove_folder,
            update_settings,
            sync_all_now,
            sync_folder_now
        ])
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten von DriveSync");
}
