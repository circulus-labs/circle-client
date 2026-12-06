// "我的 Chrome": the native side of Circle's Chrome extension (circle-docs/chrome-extension.md).
//
//   extension ⇄ native messaging ⇄ this binary as the native host ⇄ unix socket ⇄ this app
//   ⇄ the page (Tauri events / commands) ⇄ WS /v1/browser/link on the agent's home server
//
// Chrome starts the native host as `<this binary> chrome-extension://<id>/`: `native_host` then
// only turns Chrome's length-prefixed messages into lines on `<state dir>/run/chrome-link.sock`
// and back; it reads nothing. The app listens there while the user has turned 我的 Chrome on, and
// hands each line to the page, which owns the connection to the agent (loopback or end to end).
//
// Only Circle's extension may connect (Chrome checks the host manifest's allowed_origins; the app
// checks the origin again), one Chrome at a time.
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Runtime};

pub const HOST_NAME: &str = "top.circulus.chrome_host";
/// Circle's extension id: fixed by the public key in its manifest.
pub const EXTENSION_ID: &str = "cbhbclhopncdokmjakphflaojpiilaho";
/// Chrome refuses larger messages from a native host.
const MAX_TO_CHROME: usize = 1024 * 1024;
/// Chrome sends at most 64 MiB at a time.
const MAX_FROM_CHROME: usize = 64 * 1024 * 1024;

pub fn socket_path(state_dir: &Path) -> PathBuf {
    state_dir.join("run").join("chrome-link.sock")
}

// ------------------------------------------------------------------ the native host

fn to_chrome(out: &mut impl Write, message: &[u8]) -> std::io::Result<()> {
    out.write_all(&(message.len() as u32).to_le_bytes())?;
    out.write_all(message)?;
    out.flush()
}

/// Runs as Chrome's native host until either side closes.
pub fn native_host(origin: &str, state_dir: &Path) {
    let mut stdout = std::io::stdout();
    let fail = |out: &mut std::io::Stdout, code: &str, message: &str| {
        let _ = to_chrome(out, json!({ "type": "error", "code": code, "message": message }).to_string().as_bytes());
    };
    let stream = match UnixStream::connect(socket_path(state_dir)) {
        Ok(stream) => stream,
        Err(_) => return fail(&mut stdout, "app_not_running", "Circle 桌面 App 没有在运行，或者没有打开「我的 Chrome」"),
    };
    let mut to_app = match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    };
    if writeln!(to_app, "{}", json!({ "type": "origin", "origin": origin })).is_err() {
        return;
    }
    // App -> Chrome, on its own thread.
    let reader = std::thread::spawn(move || {
        let mut out = std::io::stdout();
        for line in BufReader::new(stream).lines() {
            let Ok(line) = line else { break };
            if line.len() > MAX_TO_CHROME {
                continue;
            }
            if to_chrome(&mut out, line.as_bytes()).is_err() {
                break;
            }
        }
        std::process::exit(0);
    });
    // Chrome -> app.
    let mut stdin = std::io::stdin().lock();
    loop {
        let mut head = [0u8; 4];
        if stdin.read_exact(&mut head).is_err() {
            break;
        }
        let size = u32::from_le_bytes(head) as usize;
        if size > MAX_FROM_CHROME {
            break;
        }
        let mut body = vec![0u8; size];
        if stdin.read_exact(&mut body).is_err() {
            break;
        }
        // JSON has no raw newlines, so one message is one line.
        if to_app.write_all(&body).and_then(|_| to_app.write_all(b"\n")).is_err() {
            break;
        }
    }
    let _ = to_app.shutdown(std::net::Shutdown::Both);
    drop(reader);
}

/// Registers the native host with Google Chrome for this user, pointing at this binary. Written on
/// every start (the app may have moved), only when it changed.
pub fn register_host() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    let dir = PathBuf::from(home).join("Library/Application Support/Google/Chrome/NativeMessagingHosts");
    let manifest = json!({
        "name": HOST_NAME,
        "description": "Circle",
        "path": exe,
        "type": "stdio",
        "allowed_origins": [format!("chrome-extension://{EXTENSION_ID}/")],
    });
    let text = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    let file = dir.join(format!("{HOST_NAME}.json"));
    if fs::read_to_string(&file).ok().as_deref() == Some(text.as_str()) {
        return Ok(());
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::write(&file, text).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ the app's side

static ENABLED: AtomicBool = AtomicBool::new(false);
static NEXT: AtomicU64 = AtomicU64::new(1);
/// The linked Chrome: (connection id, its stream).
static CURRENT: OnceLock<Mutex<Option<(u64, UnixStream)>>> = OnceLock::new();
static INFO: OnceLock<Mutex<HashMap<u64, Value>>> = OnceLock::new();

fn current() -> &'static Mutex<Option<(u64, UnixStream)>> {
    CURRENT.get_or_init(Default::default)
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum LinkEvent {
    Open { conn: u64 },
    Frame { conn: u64, line: String },
    Close { conn: u64 },
}

fn refuse(mut stream: UnixStream, code: &str, message: &str) {
    let _ = writeln!(stream, "{}", json!({ "type": "error", "code": code, "message": message }));
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

fn accept<R: Runtime>(app: &AppHandle<R>, stream: UnixStream) {
    let mut reader = BufReader::new(match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    });
    let mut first = String::new();
    if reader.read_line(&mut first).is_err() {
        return;
    }
    let origin = serde_json::from_str::<Value>(&first).ok().and_then(|v| v.get("origin").and_then(Value::as_str).map(str::to_string));
    if origin.as_deref() != Some(&format!("chrome-extension://{EXTENSION_ID}/")) {
        return refuse(stream, "not_circle", "只有 Circle 的扩展可以连接");
    }
    if !ENABLED.load(Ordering::SeqCst) {
        return refuse(stream, "disabled", "在 Circle 的 设置 → 浏览器 里打开「我的 Chrome」");
    }
    let conn = NEXT.fetch_add(1, Ordering::SeqCst);
    let writer = match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    };
    // One Chrome at a time: a newer one replaces the older.
    if let Some((old, previous)) = current().lock().unwrap().replace((conn, writer)) {
        let _ = previous.shutdown(std::net::Shutdown::Both);
        let _ = app.emit("chrome-link", LinkEvent::Close { conn: old });
    }
    let _ = app.emit("chrome-link", LinkEvent::Open { conn });
    for line in reader.lines() {
        let Ok(line) = line else { break };
        if let Ok(hello) = serde_json::from_str::<Value>(&line) {
            if hello.get("type").and_then(Value::as_str) == Some("hello") {
                INFO.get_or_init(Default::default).lock().unwrap().insert(conn, hello);
            }
        }
        let _ = app.emit("chrome-link", LinkEvent::Frame { conn, line });
    }
    INFO.get_or_init(Default::default).lock().unwrap().remove(&conn);
    let mut held = current().lock().unwrap();
    if held.as_ref().is_some_and(|(id, _)| *id == conn) {
        *held = None;
        drop(held);
        let _ = app.emit("chrome-link", LinkEvent::Close { conn });
    }
}

/// Listens for the native host on `<state dir>/run/chrome-link.sock` (mode 600).
pub fn start<R: Runtime>(app: AppHandle<R>, state_dir: &Path) -> Result<(), String> {
    let path = socket_path(state_dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let _ = fs::remove_file(&path);
    let listener = UnixListener::bind(&path).map_err(|e| e.to_string())?;
    crate::set_mode(&path, 0o600);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || accept(&app, stream));
        }
    });
    Ok(())
}

/// The page turns 我的 Chrome on or off; off also drops a linked Chrome.
#[tauri::command]
pub fn chrome_link_enable(enabled: bool) {
    ENABLED.store(enabled, Ordering::SeqCst);
    if !enabled {
        if let Some((_, stream)) = current().lock().unwrap().take() {
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
    }
}

/// A line from the agent to the linked Chrome.
#[tauri::command]
pub fn chrome_link_send(conn: u64, line: String) -> Result<(), String> {
    let mut held = current().lock().unwrap();
    match held.as_mut() {
        Some((id, stream)) if *id == conn => writeln!(stream, "{line}").map_err(|e| e.to_string()),
        _ => Err("not linked".into()),
    }
}

/// The page's end went away (the agent is unreachable): let the extension know and close.
#[tauri::command]
pub fn chrome_link_close(conn: u64, message: Option<String>) {
    let mut held = current().lock().unwrap();
    if held.as_ref().is_some_and(|(id, _)| *id == conn) {
        if let Some((_, mut stream)) = held.take() {
            if let Some(message) = message {
                let _ = writeln!(stream, "{}", json!({ "type": "error", "code": "agent_unreachable", "message": message }));
            }
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkStatus {
    enabled: bool,
    connected: bool,
    product: Option<String>,
}

#[tauri::command]
pub fn chrome_link_status() -> LinkStatus {
    let conn = current().lock().unwrap().as_ref().map(|(id, _)| *id);
    let product = conn.and_then(|c| {
        INFO.get_or_init(Default::default).lock().unwrap().get(&c).and_then(|h| h.get("product").and_then(Value::as_str).map(str::to_string))
    });
    LinkStatus { enabled: ENABLED.load(Ordering::SeqCst), connected: conn.is_some(), product }
}
