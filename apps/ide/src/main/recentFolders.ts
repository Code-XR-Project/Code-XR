/**
 * Recently opened folders (#14), most recent first. The Rust core keeps the
 * list and its file (src-tauri/src/recent.rs); src/sidecar/nativeRecent.ts
 * implements this over it. The list is the only set of paths the renderer may
 * ask to open without the folder picker, so a compromised page cannot open an
 * arbitrary folder by name.
 */
export interface RecentFolderStore {
    load(): Promise<void>;
    readonly folders: readonly string[];
    has(folder: unknown): folder is string;
    add(folder: string): Promise<void>;
    remove(folder: string): Promise<void>;
    clear(): Promise<void>;
}
