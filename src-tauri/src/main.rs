#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod location;
mod model;
mod notify;

use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Wry};

/// The person's languages. The web view only tells one.
#[tauri::command]
fn languages() -> Vec<String> {
    #[cfg(target_os = "macos")]
    return objc2_foundation::NSLocale::preferredLanguages().iter().map(|l| l.to_string()).collect();
    #[cfg(not(target_os = "macos"))]
    Vec::new()
}

/// Counts on while the Mac sleeps, and starts again when it does. Changing the date doesn't touch it.
#[cfg(target_os = "macos")]
#[tauri::command]
fn clock() -> f64 {
    extern "C" {
        fn clock_gettime_nsec_np(id: u32) -> u64;
    }
    const CLOCK_MONOTONIC_RAW: u32 = 4;
    unsafe { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) as f64 / 1e6 }
}
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn clock() -> f64 {
    std::time::UNIX_EPOCH.elapsed().map_or(0.0, |t| t.as_secs_f64() * 1e3)
}

/// Session tokens live in the login Keychain, where other apps can't read them without asking the user.
/// Each app identifier has its own entries, so a test copy never touches the real app's.
mod secure {
    use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};
    use tauri::AppHandle;
    const NOT_FOUND: i32 = -25300;

    #[tauri::command(async)]
    pub fn secure_get(app: AppHandle, key: String) -> Result<Option<String>, String> {
        match get_generic_password(&app.config().identifier, &key) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|e| e.to_string()),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    #[tauri::command(async)]
    pub fn secure_set(app: AppHandle, key: String, value: String) -> Result<(), String> {
        set_generic_password(&app.config().identifier, &key, value.as_bytes()).map_err(|e| e.to_string())
    }
    #[tauri::command(async)]
    pub fn secure_remove(app: AppHandle, key: String) -> Result<(), String> {
        match delete_generic_password(&app.config().identifier, &key) {
            Err(e) if e.code() != NOT_FOUND => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

type Words = std::collections::HashMap<String, String>;
/// Item ids are the command names in src/shortcuts.ts. The menu starts in English. The page then sends its own words, see src/shortcuts.ts.
fn build_menu(app: &AppHandle, words: &Words) -> tauri::Result<Menu<Wry>> {
    let said = |text: &str| words.get(text).map(String::as_str);
    let item = |id: &str, label: &str, key: Option<&str>| MenuItem::with_id(app, id, said(label).unwrap_or(label), true, key);
    let title = |text: &'static str| said(text).unwrap_or(text).to_string();
    let line = || PredefinedMenuItem::separator(app);
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(app, "Kite", true, &[
                &PredefinedMenuItem::about(app, said("About Kite"), Some(AboutMetadata::default()))?,
                &line()?,
                &item("settings", "Settings…", Some("Cmd+,"))?,
                &item("lock", "Lock Kite", Some("Cmd+L"))?,
                &line()?,
                &PredefinedMenuItem::services(app, said("Services"))?,
                &line()?,
                &PredefinedMenuItem::hide(app, said("Hide Kite"))?,
                &PredefinedMenuItem::hide_others(app, said("Hide Others"))?,
                &PredefinedMenuItem::show_all(app, said("Show All"))?,
                &line()?,
                &PredefinedMenuItem::quit(app, said("Quit Kite"))?,
            ])?,
            &Submenu::with_items(app, title("File"), true, &[
                &item("new-chat", "New Message", Some("Cmd+N"))?,
                &line()?,
                &PredefinedMenuItem::close_window(app, said("Close Window"))?,
            ])?,
            &Submenu::with_items(app, title("Edit"), true, &[
                &PredefinedMenuItem::undo(app, said("Undo"))?,
                &PredefinedMenuItem::redo(app, said("Redo"))?,
                &line()?,
                &PredefinedMenuItem::cut(app, said("Cut"))?,
                &PredefinedMenuItem::copy(app, said("Copy"))?,
                &PredefinedMenuItem::paste(app, said("Paste"))?,
                &PredefinedMenuItem::select_all(app, said("Select All"))?,
                &line()?,
                &item("search", "Search Chats", Some("Cmd+K"))?,
                &item("search-chat", "Find in Chat", Some("Cmd+F"))?,
            ])?,
            &Submenu::with_items(app, title("Go"), true, &[
                &item("chats", "Chats", Some("Cmd+1"))?,
                &item("contacts", "Contacts", Some("Cmd+2"))?,
                &item("calls", "Calls", Some("Cmd+3"))?,
                &item("threads", "Inbox", Some("Cmd+4"))?,
                &line()?,
                &item("previous-chat", "Previous Chat", Some("Alt+Up"))?,
                &item("next-chat", "Next Chat", Some("Alt+Down"))?,
                &line()?,
                &item("info", "Chat Info", Some("Cmd+Shift+I"))?,
            ])?,
            &Submenu::with_items(app, title("Window"), true, &[
                &PredefinedMenuItem::minimize(app, said("Minimize"))?,
                &PredefinedMenuItem::maximize(app, said("Zoom"))?,
                &PredefinedMenuItem::fullscreen(app, said("Full Screen"))?,
            ])?,
            &Submenu::with_items(app, title("Help"), true, &[&item("shortcuts", "Keyboard Shortcuts", None)?])?,
        ],
    )
}

#[tauri::command]
fn menu_words(app: AppHandle, words: Words) -> Result<(), String> {
    build_menu(&app, &words).and_then(|menu| app.set_menu(menu)).map(|_| ()).map_err(|e| e.to_string())
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![menu_words, languages, clock, secure::secure_get, secure::secure_set, secure::secure_remove, location::location_start, location::location_stop, model::model_state, model::model_download, model::model_cancel, model::model_remove, model::model_run, notify::notify_permission, notify::notify_show, notify::notify_clear, notify::notify_clicked, notify::notify_answers, notify::notify_answered])
        .menu(|app| build_menu(app, &Words::new()))
        .on_menu_event(|app, event| {
            show_main(app);
            let _ = app.emit("menu", event.id().as_ref());
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Kite running so messages and calls still arrive. Quit with Cmd+Q.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.app_handle().hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to start Kite");
    notify::start(app.handle());
    app.run(|app, event| {
        if let tauri::RunEvent::Reopen { .. } = event {
            show_main(app);
        }
    });
}
