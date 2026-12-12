/** Experiment mode: declarations of fileStorage.js (see the module comment there). */

import type { ExperimentStorage } from './controller';
import type { ExportBundle } from './export';

/** The subset of Node's fs/promises the storage uses. */
export interface FileApi {
    readdir(path: string): Promise<string[]>;
    readFile(path: string, encoding: 'utf8'): Promise<string>;
    writeFile(path: string, data: string, encoding: 'utf8'): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    rm(path: string, options: { force: boolean }): Promise<void>;
    mkdir(path: string, options: { recursive: boolean }): Promise<unknown>;
}

export declare function createFileStorage(options: { dir: string; fs: FileApi; join(...parts: string[]): string }): ExperimentStorage;
export declare function writeExportBundle(parent: string, bundle: ExportBundle, options: { fs: FileApi; join(...parts: string[]): string; now?: number }): Promise<string>;
