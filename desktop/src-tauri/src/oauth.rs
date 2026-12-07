// OAuth redirects caught on this device's loopback (RFC 8252 §7.3), for a server reached only
// through the end-to-end relay: the provider sends the browser to http://127.0.0.1:<port>/oauth/callback,
// and the page hands the query to the agent through the encrypted tunnel. The relay never sees it.
//
//   oauth_listen()                 → port; binds 127.0.0.1 on a free port
//   oauth_wait(port)               → the callback's query string (waits up to 10 minutes)
//   oauth_reply(port, ok, message) → answers the waiting browser tab and closes the listener
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::State;

pub const CALLBACK_PATH: &str = "/oauth/callback";
const WAIT: Duration = Duration::from_secs(10 * 60);
const MAX_REQUEST: usize = 16 * 1024;

#[derive(Default)]
pub struct OAuthState(Mutex<HashMap<u16, Pending>>);

#[derive(Default)]
struct Pending {
    listener: Option<TcpListener>,
    /// The browser tab's connection, held open until oauth_reply answers it.
    stream: Option<TcpStream>,
}

#[tauri::command]
pub fn oauth_listen(state: State<'_, OAuthState>) -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    state.0.lock().unwrap().insert(port, Pending { listener: Some(listener), stream: None });
    Ok(port)
}

#[tauri::command]
pub async fn oauth_wait(state: State<'_, OAuthState>, port: u16) -> Result<String, String> {
    let listener = state
        .0
        .lock()
        .unwrap()
        .get_mut(&port)
        .and_then(|p| p.listener.take())
        .ok_or("no listener on that port")?;
    let result = tauri::async_runtime::spawn_blocking(move || accept_callback(listener)).await.map_err(|e| e.to_string())?;
    let mut map = state.0.lock().unwrap();
    match result {
        Ok((query, stream)) => {
            if let Some(p) = map.get_mut(&port) {
                p.stream = Some(stream);
            }
            Ok(query)
        }
        Err(e) => {
            map.remove(&port);
            Err(e)
        }
    }
}

#[tauri::command]
pub fn oauth_reply(state: State<'_, OAuthState>, port: u16, ok: bool, message: String) {
    let Some(pending) = state.0.lock().unwrap().remove(&port) else { return };
    if let Some(mut stream) = pending.stream {
        let title = if ok { "已连接" } else { "没有连上" };
        let hint = if ok { "可以关掉这个页面，回到 Circle 了。" } else { "回到 Circle 的设置里再试一次。" };
        respond(&mut stream, if ok { 200 } else { 400 }, &page(title, &message, hint));
    }
}

/// Waits for the browser's GET /oauth/callback; anything else (a favicon, a stray probe) gets 404.
fn accept_callback(listener: TcpListener) -> Result<(String, TcpStream), String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + WAIT;
    loop {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                match read_target(&mut stream) {
                    Some(target) => match callback_query(&target) {
                        Some(query) => return Ok((query, stream)),
                        None => respond(&mut stream, 404, "not found"),
                    },
                    None => respond(&mut stream, 400, "bad request"),
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() >= deadline {
                    return Err("授权等太久了，已经取消。回到设置里重新连接。".into());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// The request target of a GET, read up to the end of the headers.
fn read_target(stream: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 2048];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 || buf.len() + n > MAX_REQUEST {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let head = String::from_utf8_lossy(&buf);
    let mut parts = head.lines().next()?.split(' ');
    if parts.next()? != "GET" {
        return None;
    }
    parts.next().map(str::to_string)
}

/// The query of `/oauth/callback?…`; None for any other path.
pub fn callback_query(target: &str) -> Option<String> {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    (path == CALLBACK_PATH).then(|| query.to_string())
}

fn respond(stream: &mut TcpStream, status: u16, body: &str) {
    let reason = match status {
        200 => "OK",
        404 => "Not Found",
        _ => "Bad Request",
    };
    let _ = write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\ncontent-type: text/html; charset=utf-8\r\ncache-control: no-store\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

fn page(title: &str, message: &str, hint: &str) -> String {
    format!(
        "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>Circle：{t}</title>\
<body style=\"font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;line-height:1.6\">\
<h1 style=\"font-size:1.4rem\">{t}</h1><p>{m}</p><p style=\"color:#666\">{h}</p></body></html>",
        t = escape(title),
        m = escape(message),
        h = escape(hint)
    )
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_callback_path_counts() {
        assert_eq!(callback_query("/oauth/callback?state=s&code=c").as_deref(), Some("state=s&code=c"));
        assert_eq!(callback_query("/oauth/callback").as_deref(), Some(""));
        assert_eq!(callback_query("/favicon.ico"), None);
        assert_eq!(callback_query("/oauth/callback/x?code=c"), None);
    }

    #[test]
    fn a_browser_gets_its_answer_after_the_query_is_handed_over() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || accept_callback(listener));

        let get = |path: &str| {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(s, "GET {path} HTTP/1.1\r\nhost: 127.0.0.1\r\n\r\n").unwrap();
            s
        };
        let mut stray = get("/favicon.ico");
        let mut out = String::new();
        stray.read_to_string(&mut out).unwrap();
        assert!(out.starts_with("HTTP/1.1 404"));

        let mut browser = get("/oauth/callback?state=s&code=c");
        let (query, mut stream) = server.join().unwrap().unwrap();
        assert_eq!(query, "state=s&code=c");
        respond(&mut stream, 200, &page("已连接", "Gmail <me@example.com>", "ok"));
        drop(stream);
        let mut out = String::new();
        browser.read_to_string(&mut out).unwrap();
        assert!(out.starts_with("HTTP/1.1 200"));
        assert!(out.contains("Gmail &lt;me@example.com&gt;"));
    }
}
