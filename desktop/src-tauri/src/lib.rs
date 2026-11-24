// Circle desktop, native side. The page runs @circle/client-core itself; this side gives it
// what a browser cannot: files for configuration and the history cache, the OS keychain for
// the device credential, a save dialog, the dock badge, and the HTTP / WebSocket / notification
// / opener plugins (requests go out from Rust, so no CORS or mixed-content rules apply).
//
// Env:
//   CIRCLE_PROFILE=dev        separate data folder and keychain entry (e.g. for development)
//   CIRCLE_GATEWAY=http://…   server address prefilled on first start
//   CIRCLE_DEBUG_EVAL_PORT    debug builds only: see debug.rs
use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, Runtime};

#[cfg(debug_assertions)]
mod debug;

const DEFAULT_ADDRESS: &str = "http://127.0.0.1:8080";

fn profile() -> Option<String> {
    std::env::var("CIRCLE_PROFILE").ok().filter(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    platform: &'static str,
    version: String,
    default_address: String,
    default_device_name: String,
}

#[tauri::command]
fn app_info<R: Runtime>(app: AppHandle<R>) -> AppInfo {
    let host = gethostname::gethostname().to_string_lossy().trim_end_matches(".local").to_string();
    AppInfo {
        platform: std::env::consts::OS,
        version: app.package_info().version.to_string(),
        default_address: std::env::var("CIRCLE_GATEWAY").unwrap_or_else(|_| DEFAULT_ADDRESS.to_string()),
        default_device_name: default_device_name(&host),
    }
}

/// What the pairing form suggests as this device's name. iOS reports the Mac's name in the
/// simulator and a generic one on a phone, so it just says iPhone.
fn default_device_name(host: &str) -> String {
    if cfg!(target_os = "ios") {
        "iPhone".to_string()
    } else if host.is_empty() {
        "Circle 桌面".to_string()
    } else {
        format!("{host}（桌面）")
    }
}

// ------------------------------------------------------------------ JSON documents
// `kv` holds configuration, `cache` the history cache (may be thrown away).

fn store_path<R: Runtime>(app: &AppHandle<R>, scope: &str, key: &str) -> Result<PathBuf, String> {
    if scope != "kv" && scope != "cache" {
        return Err(format!("unknown store {scope}"));
    }
    let mut dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if let Some(p) = profile() {
        dir.push(format!("profile-{p}"));
    }
    dir.push(scope);
    // Keys look like "config" or "history/srv_…"; keep them readable but flat and safe.
    let name: String = key.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' }).collect();
    if name.is_empty() || name.starts_with('.') {
        return Err("bad key".into());
    }
    dir.push(format!("{name}.json"));
    Ok(dir)
}

#[tauri::command]
fn store_get<R: Runtime>(app: AppHandle<R>, scope: String, key: String) -> Result<Option<Value>, String> {
    let path = store_path(&app, &scope, &key)?;
    match fs::read(&path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()), // a corrupt file reads as missing
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn store_set<R: Runtime>(app: AppHandle<R>, scope: String, key: String, value: Value) -> Result<(), String> {
    let path = store_path(&app, &scope, &key)?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    // Write then rename, so a crash never leaves half a file.
    let partial = path.with_extension("json.part");
    fs::write(&partial, serde_json::to_vec(&value).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(&partial, &path).map_err(|e| e.to_string())
}

#[tauri::command]
fn store_delete<R: Runtime>(app: AppHandle<R>, scope: String, key: String) -> Result<(), String> {
    match fs::remove_file(store_path(&app, &scope, &key)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

// ------------------------------------------------------------------ device credential (OS keychain)
// macOS, iOS, Windows and Linux; Android has no keyring backend yet.

#[cfg(not(target_os = "android"))]
fn keychain(key: &str) -> Result<keyring::Entry, String> {
    let service = match profile() {
        Some(p) => format!("Circle ({p})"),
        None => "Circle".to_string(),
    };
    keyring::Entry::new(&service, key).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
fn secret_get(key: String) -> Result<Option<String>, String> {
    match keychain(&key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
fn secret_set(key: String, value: String) -> Result<(), String> {
    keychain(&key)?.set_password(&value).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
fn secret_delete(key: String) -> Result<(), String> {
    match keychain(&key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

// ------------------------------------------------------------------ files and the window

/// Saves an attachment: the body is the file's bytes, `x-name` (URL-encoded) the suggested name.
/// The user picks the place in a save dialog, so the page cannot write anywhere on its own.
#[tauri::command]
async fn save_attachment<R: Runtime>(app: AppHandle<R>, request: Request<'_>) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("send the file as raw bytes".into());
    };
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).map(percent_decode).unwrap_or_default();
    let mut dialog = app.dialog().file().set_file_name(name.replace(['/', '\\'], "_"));
    if let Ok(downloads) = app.path().download_dir() {
        dialog = dialog.set_directory(downloads);
    }
    let Some(target) = dialog.blocking_save_file() else {
        return Ok(false);
    };
    let path = target.into_path().map_err(|e| e.to_string())?;
    fs::write(path, bytes).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Number of cards waiting for an answer, on the dock / taskbar icon.
/// Mobile: not yet (the home-screen badge comes with push notifications).
#[tauri::command]
fn set_badge<R: Runtime>(app: AppHandle<R>, count: i64) {
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_badge_count(if count > 0 { Some(count) } else { None });
    }
    #[cfg(mobile)]
    let _ = (app, count);
}

#[tauri::command]
fn focus_window<R: Runtime>(app: AppHandle<R>) {
    show_main(&app);
}

fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(desktop)]
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Some(v) = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // A second launch brings the running window to the front instead.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)));
    let builder = builder
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_websocket::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_glass::init());
    #[cfg(debug_assertions)]
    let builder = builder.setup(|app| {
        debug::start(app.handle().clone());
        Ok(())
    });
    builder
        .invoke_handler(tauri::generate_handler![
            app_info,
            store_get,
            store_set,
            store_delete,
            #[cfg(not(target_os = "android"))]
            secret_get,
            #[cfg(not(target_os = "android"))]
            secret_set,
            #[cfg(not(target_os = "android"))]
            secret_delete,
            save_attachment,
            set_badge,
            focus_window,
            #[cfg(debug_assertions)]
            debug::debug_report,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Circle");
}
