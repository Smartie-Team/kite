//! Notifications through native/mac, which also tells when one was clicked.
//! Emits `notified` after a click. The page then takes what it was about, which also works for the click that started Kite.
//! Emits `answered` after a reply or "Mark as Read" on one. Each of them is kept until the page says that it's done.
use std::ffi::{c_char, c_int, CStr, CString};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

extern "C" {
    fn kite_notify_start(opened: extern "C" fn(*const c_char), answered: extern "C" fn(*const c_char, *const c_char, *const c_char));
    fn kite_notify_permission(ask: bool) -> c_int;
    fn kite_notify_show(title: *const c_char, body: *const c_char, room: *const c_char, about: *const c_char, answer: *const c_char);
    fn kite_notify_clear(room: *const c_char);
}

static APP: OnceLock<AppHandle> = OnceLock::new();
static CLICKED: Mutex<Option<String>> = Mutex::new(None);
/// The id, and all of it as the page reads it.
static ANSWERS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

extern "C" fn answered(kind: *const c_char, text: *const c_char, about: *const c_char) {
    // SAFETY: as in `opened`.
    let [kind, text, about] = [kind, text, about].map(|s| unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned());
    let at = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let mut answers = ANSWERS.lock().unwrap();
    let id = format!("{}-{}", at.as_nanos(), answers.len());
    let said = serde_json::json!({ "id": &id, "kind": kind, "text": text, "at": at.as_millis() as u64, "about": about });
    answers.push((id, said.to_string()));
    drop(answers);
    if let Some(app) = APP.get() {
        let _ = app.emit("answered", ());
    }
}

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
    // SAFETY: both are there for as long as the program runs.
    unsafe { kite_notify_start(opened, answered) }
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
pub fn notify_show(title: String, body: String, room: String, about: String, answer: String) {
    let (title, body, room, about, answer) = (c(title), c(body), c(room), c(about), c(answer));
    // SAFETY: the other side copies the strings before it returns.
    unsafe { kite_notify_show(title.as_ptr(), body.as_ptr(), room.as_ptr(), about.as_ptr(), answer.as_ptr()) }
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
/// What was done on notifications and isn't carried out yet.
#[tauri::command]
pub fn notify_answers() -> Vec<String> {
    ANSWERS.lock().unwrap().iter().map(|(_, said)| said.clone()).collect()
}
#[tauri::command]
pub fn notify_answered(id: String) {
    ANSWERS.lock().unwrap().retain(|(other, _)| *other != id);
}
