fn main() {
    // The two commands of the IDE are declared, so only a capability can allow
    // them: capabilities/app.json grants them to the main window's local pages.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["codexr_ipc", "codexr_events", "codexr_log"])),
    )
    .expect("failed to run tauri-build");
}
