fn main() {
    // The commands of the IDE are declared, so only a capability can allow them:
    // capabilities/app.json grants codexr_ipc, codexr_events and codexr_log to the main window's local pages,
    // capabilities/scene.json the scene bridge's to the scene views' loopback pages.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
        "codexr_ipc",
        "codexr_events",
        "codexr_log",
        "codexr_scene",
    ])))
    .expect("failed to run tauri-build");
}
