//! Notifications through native/mac, which also tells when one was clicked.
//! Emits `notified` after a click. The page then takes what it was about, which also works for the click that started Kite.
use std::ffi::{c_char, c_int, CStr, CString};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

extern "C" {
    fn kite_notify_start(opened: extern "C" fn(*const c_char));
    fn kite_notify_permission(ask: bool) -> c_int;
    fn kite_notify_show(title: *const c_char, body: *const c_char, room: *const c_char, about: *const c_char);
    fn kite_notify_clear(room: *const c_char);
}

static APP: OnceLock<AppHandle> = OnceLock::new();
static CLICKED: Mutex<Option<String>> = Mutex::new(None);

extern "C" fn opened(about: *const c_char) {
    // SAFETY: native/mac passes a string that ends with a zero and lives until this returns.
    let about = unsafe { CStr::from_ptr(about) }.to_string_lossy().into_owned();
    *CLICKED.lock().unwrap() = Some(about);
    if let Some(app) = APP.get() {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || crate::show_main(&handle));
        let _ = app.emit("notified", ());
    }
}

pub fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
    // SAFETY: `opened` is there for as long as the program runs.
    unsafe { kite_notify_start(opened) }
}

fn c(s: String) -> CString {
    CString::new(s.replace('\0', "")).unwrap_or_default()
}

/// Someone may take hours to answer the system's question, so this waits on a thread of its own.
#[tauri::command]
pub async fn notify_permission(ask: bool) -> &'static str {
    let answer = tauri::async_runtime::spawn_blocking(move || unsafe { kite_notify_permission(ask) }).await;
    ["default", "granted", "denied"][answer.unwrap_or(0).clamp(0, 2) as usize]
}
#[tauri::command(async)]
pub fn notify_show(title: String, body: String, room: String, about: String) {
    let (title, body, room, about) = (c(title), c(body), c(room), c(about));
    // SAFETY: the other side copies the strings before it returns.
    unsafe { kite_notify_show(title.as_ptr(), body.as_ptr(), room.as_ptr(), about.as_ptr()) }
}
#[tauri::command(async)]
pub fn notify_clear(rooms: Vec<String>, all: bool) {
    if all {
        // SAFETY: no room means all of them.
        unsafe { kite_notify_clear(std::ptr::null()) }
    }
    for room in rooms.into_iter().map(c) {
        // SAFETY: as above.
        unsafe { kite_notify_clear(room.as_ptr()) }
    }
}
/// What the last click was about, once.
#[tauri::command]
pub fn notify_clicked() -> Option<String> {
    CLICKED.lock().unwrap().take()
}
