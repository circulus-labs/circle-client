// Debug builds only: lets a script drive the page for automated checks, since WKWebView has
// no remote DevTools protocol. With CIRCLE_DEBUG_EVAL_PORT=<port>, a loopback TCP server
// takes one JavaScript expression per connection (until the client shuts down writing),
// evaluates it in the main window (promises are awaited) and writes back the JSON result.
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Manager, Runtime};

static WAITING: OnceLock<Mutex<HashMap<u64, TcpStream>>> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(1);

fn waiting() -> &'static Mutex<HashMap<u64, TcpStream>> {
    WAITING.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn start<R: Runtime>(app: AppHandle<R>) {
    let Some(port) = std::env::var("CIRCLE_DEBUG_EVAL_PORT").ok().and_then(|p| p.parse::<u16>().ok()) else {
        return;
    };
    std::thread::spawn(move || {
        let listener = match TcpListener::bind(("127.0.0.1", port)) {
            Ok(l) => l,
            Err(e) => return eprintln!("[circle] debug eval: cannot listen on {port}: {e}"),
        };
        eprintln!("[circle] debug eval listening on 127.0.0.1:{port}");
        for stream in listener.incoming().flatten() {
            let mut stream = stream;
            let mut js = String::new();
            if stream.read_to_string(&mut js).is_err() {
                continue;
            }
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            waiting().lock().unwrap().insert(id, stream);
            let script = format!(
                "(async () => {{ let r; try {{ r = {{ ok: true, value: await ({js}) }} }} catch (e) {{ r = {{ ok: false, error: String(e && e.stack || e) }} }} \
                 window.__TAURI_INTERNALS__.invoke('debug_report', {{ id: {id}, result: JSON.stringify(r) }}) }})()"
            );
            match app.get_webview_window("main") {
                Some(window) => {
                    if let Err(e) = window.eval(&script) {
                        report(id, format!("{{\"ok\":false,\"error\":\"eval failed: {e}\"}}"));
                    }
                }
                None => report(id, "{\"ok\":false,\"error\":\"no main window\"}".into()),
            }
        }
    });
}

fn report(id: u64, result: String) {
    if let Some(mut stream) = waiting().lock().unwrap().remove(&id) {
        let _ = stream.write_all(result.as_bytes());
    }
}

#[tauri::command]
pub fn debug_report(id: u64, result: String) {
    report(id, result);
}
