// The probes of the main webview. Each one answers "does this part of the IDE's
// web stack work in this engine", with numbers; the result goes to the Rust side
// in one `report` call, which prints it and exits.

import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?worker';

const T0 = performance.now();
const result = { ok: false, href: location.href, origin: location.origin, userAgent: navigator.userAgent, probes: {}, features: {}, errors: [] };
const workersStarted = [];

window.addEventListener('error', (event) => result.errors.push(`error: ${event.message} @ ${event.filename}:${event.lineno}`));
window.addEventListener('unhandledrejection', (event) => result.errors.push(`unhandledrejection: ${String(event.reason && (event.reason.stack || event.reason))}`));

function invoke(cmd, args) {
    if (!window.__TAURI_INTERNALS__) {
        return Promise.reject(new Error('no Tauri IPC in this page'));
    }
    return window.__TAURI_INTERNALS__.invoke(cmd, args);
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, what) {
    return Promise.race([promise, sleep(ms).then(() => { throw new Error(`${what}: timed out after ${ms} ms`); })]);
}

async function waitFor(check, ms, what) {
    const end = performance.now() + ms;
    for (;;) {
        const value = await check();
        if (value) {
            return value;
        }
        if (performance.now() > end) {
            throw new Error(`${what}: not reached in ${ms} ms`);
        }
        await sleep(50);
    }
}

async function probe(name, fn, ms = 20000) {
    invoke('progress', { step: `start ${name}` }).catch(() => {});
    const started = performance.now();
    document.getElementById('status').textContent = `probe: ${name}`;
    try {
        const value = await withTimeout(fn(), ms, name);
        result.probes[name] = { ok: value.ok !== false, ms: Math.round(performance.now() - started), ...value };
    } catch (error) {
        result.probes[name] = { ok: false, ms: Math.round(performance.now() - started), error: String((error && error.stack) || error) };
    }
}

// -- Monaco ------------------------------------------------------------------

globalThis.MonacoEnvironment = {
    getWorker(_workerId, label) {
        workersStarted.push(label);
        switch (label) {
            case 'json': return new JsonWorker();
            case 'typescript': case 'javascript': return new TsWorker();
            default: return new EditorWorker();
        }
    },
};

async function monacoProbe() {
    const tsModel = monaco.editor.createModel('const answer: number = ;\nexport function add(a: number, b: number) { return a + b; }\n', 'typescript', monaco.Uri.parse('file:///spike/probe.ts'));
    const jsonModel = monaco.editor.createModel('{ "a": 1, }', 'json', monaco.Uri.parse('file:///spike/probe.json'));
    const editor = monaco.editor.create(document.getElementById('editor'), { model: tsModel, automaticLayout: false, minimap: { enabled: true } });
    const lines = await waitFor(() => document.querySelectorAll('#editor .view-line').length, 5000, 'view-lines');
    const tsMarkers = await waitFor(() => {
        const markers = monaco.editor.getModelMarkers({ resource: tsModel.uri });
        return markers.length ? markers : null;
    }, 15000, 'TypeScript worker diagnostics');
    const getWorker = await monaco.typescript.getTypeScriptWorker();
    const client = await getWorker(tsModel.uri);
    const syntactic = await client.getSyntacticDiagnostics(tsModel.uri.toString());
    const navTree = await client.getNavigationTree(tsModel.uri.toString());
    const jsonMarkers = await waitFor(() => {
        const markers = monaco.editor.getModelMarkers({ resource: jsonModel.uri });
        return markers.length ? markers : null;
    }, 15000, 'JSON worker diagnostics');
    // The editor worker (diff, links, word ranges): a diff is computed there.
    const original = monaco.editor.createModel('one\ntwo\nthree\n', 'plaintext');
    const modified = monaco.editor.createModel('one\n2\nthree\nfour\n', 'plaintext');
    const diffHost = document.createElement('div');
    diffHost.style.cssText = 'width:600px;height:120px';
    document.getElementById('left').appendChild(diffHost);
    const diff = monaco.editor.createDiffEditor(diffHost, { renderSideBySide: true });
    diff.setModel({ original, modified });
    const changes = await waitFor(() => {
        const list = diff.getLineChanges();
        return list && list.length ? list : null;
    }, 10000, 'editor worker diff');
    return {
        version: monaco.editor.EditorType ? 'loaded' : 'unknown',
        viewLines: lines,
        tsMarkers: tsMarkers.map((m) => m.message).slice(0, 3),
        tsSyntacticDiagnostics: syntactic.length,
        tsNavigationTreeItems: navTree && navTree.childItems ? navTree.childItems.length : 0,
        jsonMarkers: jsonMarkers.map((m) => m.message).slice(0, 3),
        diffLineChanges: changes.length,
        workersStarted: [...new Set(workersStarted)],
        editorFocusable: Boolean(editor.getDomNode()),
    };
}

// -- xterm -------------------------------------------------------------------

async function xtermProbe() {
    const term = new Terminal({ rows: 8, cols: 80, fontSize: 13 });
    term.open(document.getElementById('terminal'));
    await new Promise((resolve) => term.write('hello from xterm \x1b[32mgreen\x1b[0m\r\nsecond line\r\n', resolve));
    // What the parser stored, independent of what the renderer drew.
    const buffered = term.buffer.active.getLine(0).translateToString(true);
    const rowsText = () => Array.from(document.querySelectorAll('#terminal .xterm-rows > div')).map((row) => row.textContent).join('\n');
    const drawStarted = performance.now();
    let drawn = true;
    try {
        await waitFor(() => rowsText().includes('second line'), 5000, 'xterm rows drawn');
    } catch {
        drawn = false;
    }
    const rows = document.querySelectorAll('#terminal .xterm-rows > div');
    const screen = document.querySelector('#terminal .xterm-screen');
    return {
        ok: drawn && buffered.includes('hello from xterm'),
        drawMs: Math.round(performance.now() - drawStarted),
        bufferLine0: buffered,
        rows: rows.length,
        firstRow: rows[0] ? rows[0].textContent.trim() : '',
        screen: screen ? `${screen.clientWidth}x${screen.clientHeight}` : null,
        canvases: document.querySelectorAll('#terminal canvas').length,
    };
}

// -- pdf.js ------------------------------------------------------------------

/** A one-page PDF built here (text and a filled square), so the spike needs no binary fixture. */
function makePdf() {
    const content = 'BT /F1 28 Tf 72 700 Td (Code-XR Tauri spike) Tj ET\n0.2 0.4 0.8 rg 72 500 200 120 re f\n';
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${content.length} >>\nstream\n${content}endstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [];
    objects.forEach((body, index) => {
        offsets.push(pdf.length);
        pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) {
        pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new TextEncoder().encode(pdf);
}

async function pdfProbe() {
    GlobalWorkerOptions.workerPort = new PdfWorker();
    const doc = await getDocument({ data: makePdf() }).promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 0.75 });
    const canvas = document.getElementById('pdf');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let inked = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] > 0 && (pixels[i] < 240 || pixels[i + 1] < 240 || pixels[i + 2] < 240)) {
            inked += 1;
        }
    }
    const text = await page.getTextContent();
    return {
        ok: inked > 1000,
        pages: doc.numPages,
        canvas: `${canvas.width}x${canvas.height}`,
        inkedPixels: inked,
        text: text.items.map((item) => item.str).join(' '),
    };
}

// -- Scenes ------------------------------------------------------------------

async function sceneInWebview() {
    let url;
    try {
        url = await invoke('open_scene_webview');
    } catch (error) {
        return { ok: false, created: false, error: String(error) };
    }
    try {
        const scene = await waitFor(() => invoke('take_scene'), 25000, 'scene webview report');
        return { created: true, url, ...scene };
    } finally {
        await invoke('close_scene_webview').catch(() => {});
    }
}

async function sceneInIframe() {
    const frame = document.createElement('iframe');
    frame.id = 'scene-frame';
    const reported = new Promise((resolve) => {
        window.addEventListener('message', (event) => {
            if (event.data && event.data.codexrSpikeScene) {
                resolve(event.data.codexrSpikeScene);
            }
        });
    });
    frame.src = './scene.html?mode=iframe';
    document.getElementById('right').appendChild(frame);
    try {
        return await withTimeout(reported, 25000, 'scene iframe report');
    } finally {
        frame.remove();
    }
}

// -- Features ----------------------------------------------------------------

async function features() {
    const f = result.features;
    f.navigatorXr = 'xr' in navigator;
    if (f.navigatorXr) {
        try {
            f.immersiveVr = await withTimeout(navigator.xr.isSessionSupported('immersive-vr'), 3000, 'isSessionSupported');
        } catch (error) {
            f.immersiveVr = `error: ${error}`;
        }
    }
    f.cssFieldSizing = CSS.supports('field-sizing', 'content');
    f.cssHas = CSS.supports('selector(:has(a))');
    f.cssNesting = CSS.supports('selector(&)');
    f.structuredClone = typeof structuredClone === 'function';
    f.offscreenCanvas = typeof OffscreenCanvas === 'function';
    if (f.offscreenCanvas) {
        try {
            f.offscreenWebgl2 = Boolean(new OffscreenCanvas(4, 4).getContext('webgl2'));
        } catch (error) {
            f.offscreenWebgl2 = `error: ${error}`;
        }
    }
    f.clipboard = Boolean(navigator.clipboard);
    f.clipboardReadText = Boolean(navigator.clipboard && navigator.clipboard.readText);
    f.clipboardWriteText = Boolean(navigator.clipboard && navigator.clipboard.writeText);
    f.webgpu = 'gpu' in navigator;
    f.sharedArrayBuffer = typeof SharedArrayBuffer === 'function';
    f.crossOriginIsolated = Boolean(window.crossOriginIsolated);
    f.promiseWithResolvers = typeof Promise.withResolvers === 'function';
    f.intlSegmenter = typeof Intl.Segmenter === 'function';
    f.compressionStream = typeof CompressionStream === 'function';
    f.webSocket = typeof WebSocket === 'function';
    f.serviceWorker = 'serviceWorker' in navigator;
    f.mediaDevices = Boolean(navigator.mediaDevices);
    f.getDisplayMedia = Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
    f.devicePixelRatio = window.devicePixelRatio;
    try {
        localStorage.setItem('codexr-spike', '1');
        f.localStorage = localStorage.getItem('codexr-spike') === '1';
    } catch (error) {
        f.localStorage = `error: ${error}`;
    }
    return { ok: true };
}

async function main() {
    result.firstScriptMs = Math.round(T0);
    await probe('features', features);
    await probe('monaco', monacoProbe, 30000);
    await probe('xterm', xtermProbe);
    await probe('pdf', pdfProbe);
    await probe('sceneWebview', sceneInWebview, 30000);
    await probe('sceneIframe', sceneInIframe, 30000);
    const p = result.probes;
    result.core = { monaco: p.monaco.ok, xterm: p.xterm.ok, pdf: p.pdf.ok, scene: p.sceneWebview.ok || p.sceneIframe.ok };
    result.ok = Object.values(result.core).every(Boolean);
    result.pageMs = Math.round(performance.now());
    document.getElementById('status').textContent = `done: ${result.ok}`;
    await invoke('report', { result });
}

main().catch((error) => {
    result.errors.push(`main: ${String((error && error.stack) || error)}`);
    invoke('report', { result });
});
