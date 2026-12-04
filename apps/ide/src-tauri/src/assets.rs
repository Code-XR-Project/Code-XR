//! The `codexr` scheme (#480): the built renderer (apps/ide/out/renderer),
//! served at `codexr://app/` on Linux and macOS and at
//! `http://codexr.localhost/` on Windows (WebView2 maps custom schemes so),
//! with the IDE's Content-Security-Policy and `nosniff` on every response,
//! as Electron's `serveRenderer` does (src/main/appProtocol.ts).
//!
//! Tauri's own CSP injection is off (`security.csp: null`,
//! `dangerousDisableAssetCspModification`): it would add nonces and hashes
//! to `style-src`, which cancel `'unsafe-inline'` that Monaco needs. The
//! policy is the one src/main/security.ts builds; the sidecar hands it over
//! when it opens the window.

use std::path::{Component, Path, PathBuf};

use tauri::http::{header, Request, Response, StatusCode};
use tauri::Url;

use crate::host::Shell;

pub const APP_SCHEME: &str = "codexr";
pub const APP_HOST: &str = "app";

/// Whether a page URL is the IDE's own (the only pages that may call the core or be navigated to).
pub fn is_app_url(url: &Url) -> bool {
    match url.scheme() {
        APP_SCHEME => url.host_str() == Some(APP_HOST),
        "http" | "https" if cfg!(windows) => url.host_str() == Some("codexr.localhost"),
        _ => false,
    }
}

fn mime_type(path: &Path) -> &'static str {
    match path.extension().and_then(|ext| ext.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") | Some("cjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") | Some("map") => "application/json",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A file of the renderer folder for a request path, or None (outside it, missing, or a folder).
pub fn resolve_asset(root: &Path, request_path: &str) -> Option<PathBuf> {
    let decoded = percent_decode(request_path)?;
    let relative = decoded.trim_start_matches('/');
    let relative = if relative.is_empty() { "index.html" } else { relative };
    let mut file = root.to_path_buf();
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(part) => file.push(part),
            _ => return None,
        }
    }
    let real = file.canonicalize().ok()?;
    let real_root = root.canonicalize().ok()?;
    (real.starts_with(&real_root) && real.is_file()).then_some(real)
}

fn plain(status: StatusCode, text: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header("X-Content-Type-Options", "nosniff")
        .body(text.as_bytes().to_vec())
        .expect("valid response")
}

/// Whether a request reached the app's scheme handler for the app's host. WebView2 has no
/// custom schemes: the page is `http://codexr.localhost/`, and wry hands the handler the
/// request rewritten back as `codexr://localhost/` (wry's custom_protocol_workaround).
pub fn is_app_request(scheme: Option<&str>, host: Option<&str>, windows: bool) -> bool {
    match scheme {
        Some(APP_SCHEME) => host == Some(APP_HOST) || (windows && host == Some("localhost")),
        Some("http") | Some("https") => windows && host == Some("codexr.localhost"),
        _ => false,
    }
}

pub fn serve(shell: &Shell, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let uri = request.uri();
    if !is_app_request(uri.scheme_str(), uri.host(), cfg!(windows)) {
        eprintln!("[codexr-ide] Refused a request for {uri}: not the app.");
        return plain(StatusCode::NOT_FOUND, "Not found");
    }
    crate::trace(format_args!("serve {}", uri.path()));
    let Some(file) = resolve_asset(&shell.renderer_dir(), uri.path()) else {
        eprintln!("[codexr-ide] Not found: {uri}");
        return plain(StatusCode::NOT_FOUND, "Not found");
    };
    match std::fs::read(&file) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime_type(&file))
            .header("Content-Security-Policy", shell.csp())
            .header("X-Content-Type-Options", "nosniff")
            .body(bytes)
            .expect("valid response"),
        Err(_) => plain(StatusCode::NOT_FOUND, "Not found"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_only_files_inside_the_renderer() {
        let root = std::env::temp_dir().join(format!("codexr-assets-{}", std::process::id()));
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("index.html"), "x").unwrap();
        std::fs::write(root.join("assets").join("a b.js"), "x").unwrap();
        assert!(resolve_asset(&root, "/").unwrap().ends_with("index.html"));
        assert!(resolve_asset(&root, "/assets/a%20b.js").is_some());
        assert!(resolve_asset(&root, "/../Cargo.toml").is_none());
        assert!(resolve_asset(&root, "/assets/%2e%2e/%2e%2e/etc/passwd").is_none());
        assert!(resolve_asset(&root, "/assets").is_none());
        assert!(resolve_asset(&root, "/missing.js").is_none());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn serves_the_app_host_on_every_platform() {
        assert!(is_app_request(Some("codexr"), Some("app"), false));
        assert!(!is_app_request(Some("codexr"), Some("localhost"), false));
        assert!(!is_app_request(Some("http"), Some("codexr.localhost"), false));
        // Windows: what wry hands the handler for http://codexr.localhost/index.html.
        assert!(is_app_request(Some("codexr"), Some("localhost"), true));
        assert!(is_app_request(Some("http"), Some("codexr.localhost"), true));
        assert!(!is_app_request(Some("codexr"), Some("evil"), true));
        assert!(!is_app_request(Some("https"), Some("example.com"), true));
    }

    #[test]
    fn only_the_app_origin_is_the_app() {
        assert!(is_app_url(&Url::parse("codexr://app/index.html?locale=en").unwrap()));
        assert!(!is_app_url(&Url::parse("codexr://evil/index.html").unwrap()));
        assert!(!is_app_url(&Url::parse("https://example.com/").unwrap()));
    }
}
