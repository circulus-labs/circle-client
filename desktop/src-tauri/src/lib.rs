// Circle desktop, native side. The page runs @circle/client-core itself; this side gives it
// what a browser cannot: files for configuration and the history cache, the device credential
// (a 0600 file on macOS, the OS keychain elsewhere), a save dialog, the dock badge, the HTTP /
// WebSocket / notification / opener plugins, and (on macOS all-in-one builds) automatic supervision of the bundled
// `~/.circle/workspace`-sandboxed local Circle Agent.
use std::fs;
use std::net::{SocketAddr, TcpStream};
use std::sync::OnceLock;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, Runtime};

#[cfg(target_os = "macos")]
mod chrome;
#[cfg(debug_assertions)]
mod debug;
mod oauth;

const DEFAULT_ADDRESS: &str = "http://127.0.0.1:8080";
const DEFAULT_CLOUD_URL: &str = "https://circulus.top";

fn profile() -> Option<String> {
    std::env::var("CIRCLE_PROFILE")
        .ok()
        .filter(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    platform: &'static str,
    version: String,
    default_address: String,
    default_cloud_url: String,
    default_device_name: String,
    has_bundled_agent: bool,
}

#[tauri::command]
fn app_info<R: Runtime>(app: AppHandle<R>) -> AppInfo {
    let host = gethostname::gethostname()
        .to_string_lossy()
        .trim_end_matches(".local")
        .to_string();
    AppInfo {
        platform: std::env::consts::OS,
        version: app.package_info().version.to_string(),
        default_address: std::env::var("CIRCLE_GATEWAY").unwrap_or_else(|_| DEFAULT_ADDRESS.to_string()),
        default_cloud_url: std::env::var("CIRCLE_CLOUD_URL").unwrap_or_else(|_| DEFAULT_CLOUD_URL.to_string()),
        default_device_name: default_device_name(&host),
        has_bundled_agent: find_agent_runtime(&app).is_some(),
    }
}

fn default_device_name(host: &str) -> String {
    if cfg!(target_os = "ios") {
        "iPhone".to_string()
    } else if host.is_empty() {
        "Circle 桌面".to_string()
    } else {
        format!("{host}（桌面）")
    }
}

// ------------------------------------------------------------------ bundled macOS agent runtime

fn circle_state_dir() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map(PathBuf::from).map_err(|_| "HOME is not set".to_string())?;
    let folder = match profile() {
        Some(p) => format!(".circle-{p}"),
        None => ".circle".to_string(),
    };
    Ok(home.join(folder))
}

fn valid_runtime(dir: &Path) -> bool {
    dir.join("bin").join("node").is_file() && dir.join("macos").join("runner.mjs").is_file()
}

fn find_agent_runtime<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Ok(override_dir) = std::env::var("CIRCLE_AGENT_RUNTIME_DIR") {
        let p = PathBuf::from(override_dir);
        if valid_runtime(&p) {
            return Some(p);
        }
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("agent-runtime");
        if valid_runtime(&bundled) {
            return Some(bundled);
        }
    }
    // Development only: a shipped app runs nothing but the runtime inside its own bundle.
    #[cfg(debug_assertions)]
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().take(8) {
            let candidate = ancestor.join("circle-agent").join("dist-macos").join("agent-runtime");
            if valid_runtime(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

pub(crate) fn set_mode(path: &Path, mode: u32) {
    #[cfg(unix)]
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
    #[cfg(not(unix))]
    let _ = (path, mode);
}

/// Starts the runner; returns its process id.
fn spawn_agent_runner(runtime_dir: &Path, state_dir: &Path) -> Result<u32, String> {
    let run_dir = state_dir.join("run");
    let workspace_dir = state_dir.join("workspace");
    fs::create_dir_all(&run_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&workspace_dir).map_err(|e| e.to_string())?;
    set_mode(state_dir, 0o700);
    set_mode(&run_dir, 0o700);
    set_mode(&workspace_dir, 0o755);

    let log_file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(run_dir.join("agent.log"))
        .map_err(|e| e.to_string())?;
    let err_file = log_file.try_clone().map_err(|e| e.to_string())?;

    let node = runtime_dir.join("bin").join("node");
    let runner = runtime_dir.join("macos").join("runner.mjs");
    let child = Command::new(&node)
        .arg(&runner)
        .arg("--state-dir")
        .arg(state_dir)
        .arg("--parent-pid")
        .arg(std::process::id().to_string())
        .current_dir(&workspace_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(err_file))
        .spawn()
        .map_err(|e| format!("无法启动本地 Agent 运行时：{e}"))?;
    Ok(child.id())
}

/// The loopback address of the agent this app started, while it still answers.
static LOCAL_AGENT: OnceLock<tauri::async_runtime::Mutex<Option<String>>> = OnceLock::new();

/// True while something listens at `http://host:port`.
fn answers(address: &str) -> bool {
    address
        .strip_prefix("http://")
        .and_then(|rest| rest.split('/').next())
        .and_then(|host| host.parse::<SocketAddr>().ok())
        .is_some_and(|addr| TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_ok())
}

/// Starts the bundled agent (once per run of the app; again if it went away) and returns the home
/// server's loopback entry: this Mac talks to its own agent there, not through the relay. The
/// runner stops a stale runner left from an earlier run, and quits when this app does.
async fn ensure_local_agent<R: Runtime>(app: &AppHandle<R>) -> Result<String, String> {
    let mut running = LOCAL_AGENT.get_or_init(Default::default).lock().await;
    if let Some(address) = running.as_ref().filter(|a| answers(a)) {
        return Ok(address.clone());
    }
    *running = None;
    let runtime_dir = find_agent_runtime(app).ok_or_else(|| "当前安装包未内置本地 Agent 运行时。".to_string())?;
    let state_dir = circle_state_dir()?;
    fs::create_dir_all(&state_dir).map_err(|e| e.to_string())?;
    set_mode(&state_dir, 0o700);

    let status_file = state_dir.join("run").join("status.json");
    let _ = fs::remove_file(&status_file);
    let pid = spawn_agent_runner(&runtime_dir, &state_dir)?;

    // Only the status our runner writes: a runner from an earlier run, still shutting down, may
    // write its own (with an address about to go away).
    let deadline = Instant::now() + Duration::from_secs(30);
    let address = loop {
        let address = fs::read_to_string(&status_file)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .filter(|v| v.get("pid").and_then(Value::as_u64) == Some(u64::from(pid)))
            .and_then(|v| v.get("clientUrl").and_then(|u| u.as_str()).map(str::to_string));
        if let Some(address) = address {
            break address;
        }
        if Instant::now() > deadline {
            return Err("本地 Agent 启动超时（日志位于 ~/.circle/run/agent.log）。".into());
        }
        tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(200))).await.ok();
    };
    *running = Some(address.clone());
    Ok(address)
}

#[tauri::command]
async fn start_local_agent<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    ensure_local_agent(&app).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalAgent {
    address: String,
    setup_code: String,
}

/// Starts the bundled agent and hands back what pairs this app with it directly on loopback.
#[tauri::command]
async fn bootstrap_local_agent<R: Runtime>(app: AppHandle<R>) -> Result<LocalAgent, String> {
    let address = ensure_local_agent(&app).await?;
    let runtime_dir = find_agent_runtime(&app).ok_or_else(|| "当前安装包未内置本地 Agent 运行时。".to_string())?;
    let state_dir = circle_state_dir()?;
    // A one-time setup code, written straight into the home server's store (only this user can).
    let output = Command::new(runtime_dir.join("bin").join("node"))
        .arg(runtime_dir.join("home").join("dist").join("bin.js"))
        .arg("setup-code")
        .env("GATEWAY_DATA_DIR", state_dir.join("home"))
        .env("GATEWAY_SETUP_CODE_TTL_HOURS", "0.1")
        .current_dir(&state_dir)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("无法生成本机设置码：{e}"))?;
    let text = String::from_utf8_lossy(&output.stdout);
    let setup_code = text
        .lines()
        .find_map(|line| line.strip_prefix("Setup code").and_then(|rest| rest.rsplit(": ").next()))
        .map(|code| code.trim().to_string())
        .filter(|code| !code.is_empty())
        .ok_or_else(|| format!("本机设置码生成失败：{}", String::from_utf8_lossy(&output.stderr).trim()))?;
    Ok(LocalAgent { address, setup_code })
}

// ------------------------------------------------------------------ JSON documents

fn store_path<R: Runtime>(app: &AppHandle<R>, scope: &str, key: &str) -> Result<PathBuf, String> {
    if scope != "kv" && scope != "cache" {
        return Err(format!("unknown store {scope}"));
    }
    let mut dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if let Some(p) = profile() {
        dir.push(format!("profile-{p}"));
    }
    dir.push(scope);
    let name: String = key
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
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
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn store_set<R: Runtime>(app: AppHandle<R>, scope: String, key: String, value: Value) -> Result<(), String> {
    let path = store_path(&app, &scope, &key)?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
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

// ------------------------------------------------------------------ device credential

// macOS: a file only this user can read, next to the app's other data (the way dsh and codex keep
// their credentials, and the bundled agent keeps its identity key in ~/.circle). The keychain
// trusts an app by its code signature; an ad-hoc signed build changes it on every build, so every
// update asked for the login password before Circle could start.
#[cfg(target_os = "macos")]
fn secret_path<R: Runtime>(app: &AppHandle<R>, key: &str) -> Result<PathBuf, String> {
    let mut dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if let Some(p) = profile() {
        dir.push(format!("profile-{p}"));
    }
    dir.push("secrets");
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("bad key".into());
    }
    dir.push(key);
    Ok(dir)
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn secret_get<R: Runtime>(app: AppHandle<R>, key: String) -> Result<Option<String>, String> {
    match fs::read_to_string(secret_path(&app, &key)?) {
        Ok(value) => Ok(Some(value)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn secret_set<R: Runtime>(app: AppHandle<R>, key: String, value: String) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let path = secret_path(&app, &key)?;
    let dir = path.parent().unwrap();
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    set_mode(dir, 0o700);
    // Created 0600 from the start, so the value is never readable by others, even for a moment.
    let partial = path.with_extension("part");
    let _ = fs::remove_file(&partial);
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&partial)
        .map_err(|e| e.to_string())?;
    file.write_all(value.as_bytes()).and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
    fs::rename(&partial, &path).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn secret_delete<R: Runtime>(app: AppHandle<R>, key: String) -> Result<(), String> {
    match fs::remove_file(secret_path(&app, &key)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

// Elsewhere the OS keychain: iOS Keychain, Windows Credential Manager, Secret Service on Linux.
#[cfg(not(any(target_os = "android", target_os = "macos")))]
fn keychain(key: &str) -> Result<keyring::Entry, String> {
    let service = match profile() {
        Some(p) => format!("Circle ({p})"),
        None => "Circle".to_string(),
    };
    keyring::Entry::new(&service, key).map_err(|e| e.to_string())
}

#[cfg(not(any(target_os = "android", target_os = "macos")))]
#[tauri::command]
fn secret_get(key: String) -> Result<Option<String>, String> {
    match keychain(&key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(not(any(target_os = "android", target_os = "macos")))]
#[tauri::command]
fn secret_set(key: String, value: String) -> Result<(), String> {
    keychain(&key)?.set_password(&value).map_err(|e| e.to_string())
}

#[cfg(not(any(target_os = "android", target_os = "macos")))]
#[tauri::command]
fn secret_delete(key: String) -> Result<(), String> {
    match keychain(&key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

// ------------------------------------------------------------------ files and the window

#[tauri::command]
async fn save_attachment<R: Runtime>(app: AppHandle<R>, request: Request<'_>) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("send the file as raw bytes".into());
    };
    let name = request
        .headers()
        .get("x-name")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_default();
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
            if let Some(v) = std::str::from_utf8(&bytes[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok())
            {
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
    // Started by Chrome as the native host of Circle's extension: relay, no window.
    #[cfg(target_os = "macos")]
    if let Some(origin) = std::env::args().nth(1).filter(|a| a.starts_with("chrome-extension://")) {
        if let Ok(state_dir) = circle_state_dir() {
            chrome::native_host(&origin, &state_dir);
        }
        return;
    }
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    // A profile is a separate installation in all but name: it runs next to the everyday one.
    let builder = match profile() {
        None => builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app))),
        Some(_) => builder,
    };
    let builder = builder
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_websocket::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_glass::init());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init()).plugin(tauri_plugin_deep_link::init());
    let builder = builder.setup(|app| {
        #[cfg(debug_assertions)]
        debug::start(app.handle().clone());
        // 我的 Chrome: Chrome finds the native host through a manifest; the extension's link
        // arrives on a socket under the state dir (only while the user has it turned on).
        #[cfg(target_os = "macos")]
        if let Ok(state_dir) = circle_state_dir() {
            // Only the everyday installation registers itself with Chrome; a profile is for testing.
            if profile().is_none() || std::env::var_os("CIRCLE_CHROME_HOST").is_some() {
                if let Err(e) = chrome::register_host() {
                    eprintln!("[chrome] could not register the native host: {e}");
                }
            }
            if let Err(e) = chrome::start(app.handle().clone(), &state_dir) {
                eprintln!("[chrome] could not listen for the extension: {e}");
            }
        }
        // A local agent that was started here before starts with the app. Through ensure_local_agent,
        // so the page's own start_local_agent waits for this runner instead of starting a second one.
        if let (Some(_), Ok(state_dir)) = (find_agent_runtime(app.handle()), circle_state_dir()) {
            if state_dir.join("home").join("e2e").join("identity.key").is_file() {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = ensure_local_agent(&handle).await;
                });
            }
        }
        Ok(())
    });
    builder
        .manage(oauth::OAuthState::default())
        .invoke_handler(tauri::generate_handler![
            app_info,
            bootstrap_local_agent,
            start_local_agent,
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
            #[cfg(target_os = "macos")]
            chrome::chrome_link_enable,
            #[cfg(target_os = "macos")]
            chrome::chrome_link_send,
            #[cfg(target_os = "macos")]
            chrome::chrome_link_close,
            #[cfg(target_os = "macos")]
            chrome::chrome_link_status,
            oauth::oauth_listen,
            oauth::oauth_wait,
            oauth::oauth_reply,
            #[cfg(debug_assertions)]
            debug::debug_report,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Circle");
}
