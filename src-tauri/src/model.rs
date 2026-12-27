//! The language model on this Mac's graphics chip. The work is in native/model, which the iPhone app uses too.
use serde::Serialize;
use std::ffi::{c_char, c_int, CStr, CString};

extern "C" {
    fn kite_model_state(progress: *mut f64) -> c_int;
    fn kite_model_bytes() -> i64;
    fn kite_model_download_error() -> *mut c_char;
    fn kite_model_download();
    fn kite_model_cancel();
    fn kite_model_remove() -> bool;
    fn kite_model_run(prompts: *const *const c_char, count: c_int, grammar: *const c_char, max_tokens: c_int, texts: *mut *mut c_char, error: *mut *mut c_char) -> bool;
    fn kite_model_free(text: *mut c_char);
}

/// Takes over a string from the other side and frees it there.
fn take(text: *mut c_char) -> Option<String> {
    if text.is_null() {
        return None;
    }
    // SAFETY: every string native/model hands out ends with a zero and is ours to free, once.
    unsafe {
        let s = CStr::from_ptr(text).to_string_lossy().into_owned();
        kite_model_free(text);
        Some(s)
    }
}

#[derive(Serialize)]
pub struct State {
    status: &'static str,
    progress: f64,
    bytes: i64,
    error: Option<String>,
}

#[tauri::command(async)]
pub fn model_state() -> State {
    let mut progress = 0.0;
    // SAFETY: `progress` outlives the call.
    let (status, bytes, error) = unsafe { (kite_model_state(&mut progress), kite_model_bytes(), kite_model_download_error()) };
    State { status: ["absent", "downloading", "ready"][status.clamp(0, 2) as usize], progress, bytes, error: take(error) }
}
#[tauri::command(async)]
pub fn model_download() {
    unsafe { kite_model_download() }
}
#[tauri::command(async)]
pub fn model_cancel() {
    unsafe { kite_model_cancel() }
}
#[tauri::command(async)]
pub fn model_remove() -> Result<(), String> {
    if unsafe { kite_model_remove() } { Ok(()) } else { Err("The model couldn't be removed".into()) }
}

#[tauri::command(async)]
pub fn model_run(prompts: Vec<String>, grammar: String, max_tokens: i32) -> Result<Vec<String>, String> {
    let c = |s: String| CString::new(s.replace('\0', "")).map_err(|e| e.to_string());
    let prompts = prompts.into_iter().map(c).collect::<Result<Vec<_>, _>>()?;
    let grammar = c(grammar)?;
    let pointers: Vec<_> = prompts.iter().map(|p| p.as_ptr()).collect();
    let mut texts = vec![std::ptr::null_mut(); prompts.len()];
    let mut error = std::ptr::null_mut();
    // SAFETY: all of these live until the call returns, and `texts` has room for one answer to each prompt.
    let ok = unsafe { kite_model_run(pointers.as_ptr(), pointers.len() as c_int, grammar.as_ptr(), max_tokens, texts.as_mut_ptr(), &mut error) };
    let texts = texts.into_iter().map(|t| take(t).unwrap_or_default()).collect();
    if ok { Ok(texts) } else { Err(take(error).unwrap_or_else(|| "The model stopped".into())) }
}
