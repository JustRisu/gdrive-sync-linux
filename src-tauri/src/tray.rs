use crate::{perform_sync_batch, toggle_pause_internal, AppState};
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open", "DriveSync öffnen", true, None::<&str>)?;
    let sync_item = MenuItem::with_id(app, "sync_now", "Jetzt synchronisieren", true, None::<&str>)?;
    let pause_item = MenuItem::with_id(app, "toggle_pause", "Pausieren / Fortsetzen", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Beenden", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&open_item, &sync_item, &pause_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("DriveSync – Google Drive for Linux")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            "sync_now" => {
                let app_handle = app.clone();
                let state = Arc::clone(&app.state::<Arc<AppState>>());
                tauri::async_runtime::spawn(async move {
                    perform_sync_batch(app_handle, state, None).await;
                });
            }
            "toggle_pause" => {
                let app_handle = app.clone();
                let state = Arc::clone(&app.state::<Arc<AppState>>());
                tauri::async_runtime::spawn(async move {
                    toggle_pause_internal(app_handle, state).await;
                });
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}
