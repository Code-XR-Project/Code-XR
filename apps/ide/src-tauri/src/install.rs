//! Where the IDE's files are: the source tree or an installed IDE (R12 #490,
//! docs/ide/tauri-migration.md section 15).
//!
//! The installers (apps/ide/scripts/tauriBundle.mjs) put the IDE in Tauri's
//! resource folder, laid out as:
//! `app/out` (renderer, sidecar, bridges, extension host...), `node/` (the
//! pinned Node runtime), and the Code-XR resources the extension's core reads
//! (`dist/code_analysis`, `templates`, `resources`, `test/vendor/scene-libraries`...).
//! The resource folder is `/usr/lib/Code-XR IDE` (.deb), `$APPDIR/usr/lib/Code-XR IDE`
//! (AppImage), the install folder (NSIS) or `Code-XR IDE.app/Contents/Resources` (.dmg).
//!
//! Unpackaged (a binary in Cargo's target folder) it is the source tree:
//! `apps/ide/out` and `apps/vscode-extension`, Node from `CODEXR_NODE` or PATH.
//! `CODEXR_IDE_OUT` and `CODEXR_NODE` override both, as before.

use std::path::{Path, PathBuf};

/// The file that tells an installed IDE from a resource folder that merely exists.
const MARKER: [&str; 4] = ["app", "out", "bridge", "index.js"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layout {
    /// The build output: renderer, sidecar, bridges.
    pub out: PathBuf,
    /// Where the extension's package is (its resources, templates, Python backend):
    /// the resource folder once installed, apps/vscode-extension unpackaged.
    pub install_root: PathBuf,
    /// The resource folder of an installed IDE (handed to the sidecar as `CODEXR_RESOURCES`).
    pub packaged: Option<PathBuf>,
    /// The Node the sidecar runs on.
    pub node: PathBuf,
}

/// The bundled Node in a resource folder.
pub fn bundled_node(resources: &Path) -> PathBuf {
    resources.join("node").join(if cfg!(windows) { "node.exe" } else { "node" })
}

/// Whether `resources` holds an installed IDE.
pub fn is_installed(resources: &Path) -> bool {
    MARKER.iter().fold(resources.to_path_buf(), |path, part| path.join(part)).is_file()
}

/// Whether the executable runs from Cargo's output folder: cargo keeps a `.cargo-lock` in
/// `target/<profile>`, and the binary is there or a few folders below it (`deps/`, or
/// `build/<crate>/<hash>/out/` for a test binary with Cargo's newer build-dir layout). The bundler
/// copies the resources next to that binary too (tauri-build), and a stale copy must
/// never win over the fresh `apps/ide/out`.
pub fn is_cargo_output(exe: &Path) -> bool {
    exe.ancestors().skip(1).take(5).any(|dir| dir.join(".cargo-lock").is_file())
}

/// The layout from its inputs (pure, for the tests): the resource folder Tauri
/// reports when the binary is not in Cargo's output, and the two overrides.
pub fn layout_from(source_out: &Path, resources: Option<&Path>, out_override: Option<PathBuf>, node_override: Option<PathBuf>) -> Layout {
    let packaged = resources.filter(|dir| is_installed(dir)).map(Path::to_path_buf);
    let out = out_override.unwrap_or_else(|| match &packaged {
        Some(dir) => dir.join("app").join("out"),
        None => source_out.to_path_buf(),
    });
    let install_root = match &packaged {
        Some(dir) => dir.clone(),
        None => out.join("..").join("..").join("vscode-extension"),
    };
    let node = node_override.unwrap_or_else(|| match &packaged {
        Some(dir) => bundled_node(dir),
        None => PathBuf::from("node"),
    });
    Layout { out, install_root, packaged, node }
}

/// Windows hands the resource folder back as a verbatim path (`\\?\D:\...`), which Node, the
/// TypeScript server and path comparisons treat as a different place than `D:\...` (#490).
fn without_verbatim_prefix(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => path,
    }
}

/// This process's layout.
pub fn resolve(package_info: &tauri::PackageInfo) -> Layout {
    let source_out = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("out");
    let installed = std::env::current_exe().ok().is_some_and(|exe| !is_cargo_output(&exe));
    let resources = if installed { tauri::utils::platform::resource_dir(package_info, &tauri::Env::default()).ok().map(without_verbatim_prefix) } else { None };
    let non_empty = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    let layout = layout_from(&source_out, resources.as_deref(), non_empty("CODEXR_IDE_OUT"), non_empty("CODEXR_NODE"));
    match &layout.packaged {
        Some(dir) => eprintln!("[codexr-ide] Installed IDE in {}", dir.display()),
        None if installed => eprintln!(
            "[codexr-ide] No installed IDE in {}: running from {}",
            resources.map(|dir| dir.display().to_string()).unwrap_or_default(),
            layout.out.display()
        ),
        None => {}
    }
    layout
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_the_verbatim_prefix_of_a_drive_path_only() {
        assert_eq!(without_verbatim_prefix(PathBuf::from(r"\\?\D:\a\app")), PathBuf::from(r"D:\a\app"));
        assert_eq!(without_verbatim_prefix(PathBuf::from(r"\\?\UNC\server\share")), PathBuf::from(r"\\?\UNC\server\share"));
        assert_eq!(without_verbatim_prefix(PathBuf::from("/usr/lib/x")), PathBuf::from("/usr/lib/x"));
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("codexr-install-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn install(dir: &Path) {
        let bridge = dir.join("app").join("out").join("bridge");
        std::fs::create_dir_all(&bridge).unwrap();
        std::fs::write(bridge.join("index.js"), "").unwrap();
    }

    #[test]
    fn an_installed_ide_runs_from_its_resource_folder_on_its_own_node() {
        let resources = scratch("installed");
        install(&resources);
        let layout = layout_from(Path::new("/src/apps/ide/out"), Some(&resources), None, None);
        assert_eq!(layout.out, resources.join("app").join("out"));
        assert_eq!(layout.install_root, resources);
        assert_eq!(layout.packaged.as_deref(), Some(resources.as_path()));
        assert_eq!(layout.node, resources.join("node").join(if cfg!(windows) { "node.exe" } else { "node" }));
        std::fs::remove_dir_all(&resources).unwrap();
    }

    #[test]
    fn the_overrides_win_over_an_installed_ide() {
        let resources = scratch("overrides");
        install(&resources);
        let layout = layout_from(Path::new("/src/apps/ide/out"), Some(&resources), Some(PathBuf::from("/elsewhere/out")), Some(PathBuf::from("/usr/bin/node")));
        assert_eq!(layout.out, PathBuf::from("/elsewhere/out"));
        assert_eq!(layout.node, PathBuf::from("/usr/bin/node"));
        // The extension's resources stay the installed ones.
        assert_eq!(layout.install_root, resources);
        std::fs::remove_dir_all(&resources).unwrap();
    }

    #[test]
    fn a_resource_folder_without_the_ide_is_the_source_tree() {
        let resources = scratch("empty");
        let source = Path::new("/src/apps/ide/out");
        for given in [Some(resources.as_path()), None] {
            let layout = layout_from(source, given, None, None);
            assert_eq!(layout.out, source);
            assert_eq!(layout.install_root, source.join("..").join("..").join("vscode-extension"));
            assert_eq!(layout.packaged, None);
            assert_eq!(layout.node, PathBuf::from("node"));
        }
        std::fs::remove_dir_all(&resources).unwrap();
    }

    #[test]
    fn cargo_output_is_told_from_an_install() {
        let target = scratch("cargo");
        let release = target.join("release");
        std::fs::create_dir_all(release.join("deps")).unwrap();
        std::fs::write(release.join(".cargo-lock"), "").unwrap();
        assert!(is_cargo_output(&release.join("codexr-ide")));
        assert!(is_cargo_output(&release.join("deps").join("codexr_ide-0123")));
        assert!(is_cargo_output(&release.join("build").join("codexr-ide").join("0123").join("out").join("codexr_ide-0123")));
        assert!(!is_cargo_output(&target.join("usr").join("bin").join("code-xr-ide")));
        // The test binary itself runs from Cargo's output.
        let exe = std::env::current_exe().unwrap();
        assert!(is_cargo_output(&exe), "{}", exe.display());
        std::fs::remove_dir_all(&target).unwrap();
    }
}
