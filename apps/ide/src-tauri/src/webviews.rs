//! Extensions' webviews (#484, R6 of epic #477): the Tauri side of Electron's
//! `codexr-webview://` protocol (src/main/extensions/webviewServer.ts).
//!
//! Each webview of a VS Code extension is a sandboxed `<iframe>` of the
//! workbench on an origin of its own, so it never reaches `window.codexr`,
//! the workbench's DOM or another webview. What it serves (the extension's
//! HTML with the `acquireVsCodeApi` bootstrap, and files inside its
//! `localResourceRoots` only) is decided by the sidecar's registry
//! (src/main/extensions/webviewRegistry.ts); this module only carries the
//! requests:
//!
//! - Linux (WebKitGTK) and macOS (WKWebView): the core registers the scheme
//!   `codexr-webview`; a webview's origin is `codexr-webview://<id>`, as on
//!   Electron, and each request is forwarded to the sidecar
//!   (`webview.resolve`), which answers the page, or a file this core reads.
//! - Windows (WebView2): a custom scheme is reached as the single origin
//!   `http://codexr-webview.localhost`, so it cannot give each webview its
//!   own; the sidecar serves them on a loopback port as
//!   `http://<id>.localhost:<port>` instead (src/sidecar/webviews.ts) and
//!   the scheme is not registered.
//!
//! Only the app's windows get answers: a scene view (`scene-*`) asking for a
//! webview URL gets a 404. Webview ids are 128 random bits, so one page
//! cannot guess another's origin.

// Windows registers no scheme (see above): only the navigation rule is used there.
#![cfg_attr(windows, allow(dead_code, unused_imports))]

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::http::{header, Request, Response, StatusCode};
use tauri::Url;

use crate::scene::SCENE_LABEL_PREFIX;
use crate::sidecar::Sidecar;

pub const WEBVIEW_SCHEME: &str = "codexr-webview";

/// A webview id: 32 lower-case hex characters (isWebviewId in extensionWebviewProtocol.ts).
pub fn is_webview_id(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// Whether a frame of an app window may navigate to `url`: a webview page on
/// either spelling of its origin, or the blank pages a new frame starts on.
/// Electron allows the same for the workbench's child frames (hardening.ts).
pub fn is_webview_frame_url(url: &Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match url.scheme() {
        WEBVIEW_SCHEME => url.port().is_none() && url.host_str().is_some_and(is_webview_id),
        "http" => url.port().is_some() && url.host_str().and_then(|host| host.strip_suffix(".localhost")).is_some_and(is_webview_id),
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        _ => false,
    }
}

/// Whether a request reached the scheme handler for a webview (Linux, macOS; never Windows, see above).
pub fn is_webview_request(scheme: Option<&str>, host: Option<&str>) -> bool {
    scheme == Some(WEBVIEW_SCHEME) && host.is_some_and(is_webview_id)
}

fn not_found() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "text/plain")
        .header("X-Content-Type-Options", "nosniff")
        .body(b"Not found".to_vec())
        .expect("valid response")
}

/// The response for the sidecar's answer (`WebviewHttpAnswer`: status, headers, and a `body` or a `file`).
pub fn response_of(answer: &Value) -> Response<Vec<u8>> {
    let status = answer.get("status").and_then(Value::as_u64).and_then(|code| StatusCode::from_u16(code as u16).ok()).unwrap_or(StatusCode::NOT_FOUND);
    let body = if let Some(file) = answer.get("file").and_then(Value::as_str) {
        match std::fs::read(file) {
            Ok(bytes) => bytes,
            Err(_) => return not_found(),
        }
    } else {
        answer.get("body").and_then(Value::as_str).unwrap_or_default().as_bytes().to_vec()
    };
    let mut builder = Response::builder().status(status);
    if let Some(headers) = answer.get("headers").and_then(Value::as_object) {
        for (name, value) in headers {
            if let Some(value) = value.as_str() {
                builder = builder.header(name.as_str(), value);
            }
        }
    }
    builder.body(body).unwrap_or_else(|_| not_found())
}

/// Answers one request of the `codexr-webview` scheme from the webview `label` (see the module's comment).
pub async fn serve(sidecar: Arc<Sidecar>, label: String, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let uri = request.uri();
    if label.starts_with(SCENE_LABEL_PREFIX) || !is_webview_request(uri.scheme_str(), uri.host()) {
        eprintln!("[codexr-ide] Refused a webview request for {uri} from {label}.");
        return not_found();
    }
    match sidecar.request("webview.resolve", json!({ "method": request.method().as_str(), "url": uri.to_string() })).await {
        Ok(answer) => response_of(&answer),
        Err(error) => {
            eprintln!("[codexr-ide] A webview request failed ({uri}): {error}");
            not_found()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn knows_a_webview_id() {
        assert!(is_webview_id(ID));
        assert!(!is_webview_id(&ID.to_uppercase()));
        assert!(!is_webview_id(&ID[1..]));
        assert!(!is_webview_id("0123456789abcdef0123456789abcdeg"));
    }

    #[test]
    fn lets_frames_navigate_to_webview_pages_only() {
        let url = |text: &str| Url::parse(text).unwrap();
        assert!(is_webview_frame_url(&url(&format!("codexr-webview://{ID}/index.html?v=1#x"))));
        assert!(is_webview_frame_url(&url(&format!("http://{ID}.localhost:4123/index.html"))));
        assert!(is_webview_frame_url(&url("about:blank")));
        assert!(is_webview_frame_url(&url("about:srcdoc")));
        assert!(!is_webview_frame_url(&url("codexr-webview://evil/index.html")));
        assert!(!is_webview_frame_url(&url(&format!("codexr-webview://{ID}:8/index.html"))));
        assert!(!is_webview_frame_url(&url(&format!("http://{ID}.localhost/index.html"))), "the loopback origin has a port");
        assert!(!is_webview_frame_url(&url(&format!("https://{ID}.localhost:4123/"))));
        assert!(!is_webview_frame_url(&url(&format!("http://{ID}.example.com:4123/"))));
        assert!(!is_webview_frame_url(&url(&format!("http://u:p@{ID}.localhost:4123/"))));
        assert!(!is_webview_frame_url(&url("https://example.com/")));
        assert!(!is_webview_frame_url(&url("about:config")));
    }

    #[test]
    fn serves_webview_hosts_only() {
        assert!(is_webview_request(Some(WEBVIEW_SCHEME), Some(ID)));
        assert!(!is_webview_request(Some(WEBVIEW_SCHEME), Some("localhost")), "WebView2's single origin is never served");
        assert!(!is_webview_request(Some("codexr"), Some(ID)));
        assert!(!is_webview_request(Some(WEBVIEW_SCHEME), None));
    }

    #[test]
    fn builds_the_response_the_sidecar_describes() {
        let page = response_of(&json!({ "status": 200, "headers": { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }, "body": "<p>hi</p>" }));
        assert_eq!(page.status(), StatusCode::OK);
        assert_eq!(page.headers().get("content-type").unwrap(), "text/html; charset=utf-8");
        assert_eq!(page.headers().get("cache-control").unwrap(), "no-store");
        assert_eq!(page.body(), b"<p>hi</p>");

        let file = std::env::temp_dir().join(format!("codexr-webview-{}.js", std::process::id()));
        std::fs::write(&file, b"let a = 1;").unwrap();
        let served = response_of(&json!({ "status": 200, "headers": { "content-type": "text/javascript" }, "file": file.to_string_lossy() }));
        assert_eq!(served.body(), b"let a = 1;");
        std::fs::remove_file(&file).unwrap();
        assert_eq!(response_of(&json!({ "status": 200, "headers": {}, "file": file.to_string_lossy() })).status(), StatusCode::NOT_FOUND, "a file gone since");

        let missing = response_of(&json!({ "status": 404, "headers": { "content-type": "text/plain" }, "body": "Not found" }));
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        assert_eq!(response_of(&Value::Null).status(), StatusCode::NOT_FOUND);
    }
}
