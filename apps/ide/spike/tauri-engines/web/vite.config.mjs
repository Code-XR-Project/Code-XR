// The spike's frontend: two pages (the probes and the scene) built from the
// packages the IDE already uses (monaco-editor, @xterm/xterm, pdfjs-dist), plus
// the vendored scene libraries copied next to them. The output is embedded in
// the Rust binary by tauri::generate_context!() and served under codexr://.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCENE_LIBRARIES = path.resolve(HERE, '../../../../vscode-extension/test/vendor/scene-libraries');
const VENDOR = ['aframe-1.7.1.min.js', 'aframe-babia-components-1.5.0.min.js'];

/** Copies the classic scene scripts as they are (the generated scenes load them as plain <script>s). */
function sceneLibraries() {
    return {
        name: 'codexr-spike-scene-libraries',
        generateBundle() {
            for (const file of VENDOR) {
                this.emitFile({ type: 'asset', fileName: `vendor/${file}`, source: fs.readFileSync(path.join(SCENE_LIBRARIES, file)) });
            }
        },
        configureServer(server) {
            server.middlewares.use('/vendor/', (req, res, next) => {
                const file = path.join(SCENE_LIBRARIES, path.basename(req.url || ''));
                if (!fs.existsSync(file)) {
                    next();
                    return;
                }
                res.setHeader('Content-Type', 'text/javascript');
                res.end(fs.readFileSync(file));
            });
        },
    };
}

export default defineConfig({
    configFile: false,
    root: HERE,
    base: './',
    logLevel: 'warn',
    plugins: [sceneLibraries()],
    build: {
        outDir: path.join(HERE, 'dist'),
        emptyOutDir: true,
        // Not the IDE's chrome140: the same bundle has to parse in WebKit too.
        target: 'es2022',
        sourcemap: false,
        chunkSizeWarningLimit: 10000,
        rollupOptions: {
            input: { index: path.join(HERE, 'index.html'), scene: path.join(HERE, 'scene.html') },
        },
    },
});
