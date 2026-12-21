fn main() {
    // The commands of the IDE are declared, so only a capability can allow them:
    // capabilities/app.json grants codexr_ipc, codexr_events and codexr_log to the main window's local pages,
    // capabilities/scene.json the scene bridge's to the scene views' loopback pages,
    // capabilities/preview.json the element picker's to the local previews' loopback pages (#949).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
        "codexr_ipc",
        "codexr_events",
        "codexr_log",
        "codexr_scene",
        "codexr_preview",
    ])))
    .expect("failed to run tauri-build");
}
