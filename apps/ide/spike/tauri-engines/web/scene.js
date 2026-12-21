// The scene probe: A-Frame + BabiaXR from the vendored libraries, a few hundred
// boxes and one BabiaXR chart, then the WebGL context and the average frame rate
// over 5 s. Runs in the second webview (?mode=webview, reports over IPC) or in
// an iframe of the main page (?mode=iframe, reports with postMessage).

const MODE = new URLSearchParams(location.search).get('mode') || 'unknown';
const BOXES = 400;
const FPS_WINDOW_MS = 5000;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function webglInfo(renderer) {
    const gl = renderer.getContext();
    const info = {
        webgl2: typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext,
        version: gl.getParameter(gl.VERSION),
        shadingLanguage: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
        vendor: gl.getParameter(gl.VENDOR),
        renderer: gl.getParameter(gl.RENDERER),
        maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
        antialias: Boolean(gl.getContextAttributes() && gl.getContextAttributes().antialias),
    };
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    info.debugRendererInfo = Boolean(debug);
    if (debug) {
        info.unmaskedVendor = gl.getParameter(debug.UNMASKED_VENDOR_WEBGL);
        info.unmaskedRenderer = gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
    }
    return info;
}

function measureFps(ms) {
    return new Promise((resolve) => {
        let frames = 0;
        let worst = 0;
        let last = 0;
        let start = 0;
        const tick = (now) => {
            if (!start) {
                start = now;
                last = now;
            } else {
                frames += 1;
                worst = Math.max(worst, now - last);
                last = now;
            }
            if (now - start < ms) {
                requestAnimationFrame(tick);
            } else {
                resolve({ frames, seconds: (now - start) / 1000, fps: Math.round((frames / ((now - start) / 1000)) * 10) / 10, worstFrameMs: Math.round(worst * 10) / 10 });
            }
        };
        requestAnimationFrame(tick);
    });
}

async function run() {
    const started = performance.now();
    const result = { mode: MODE, ok: false, aframe: window.AFRAME ? window.AFRAME.version : null };
    const sceneEl = document.querySelector('a-scene');
    if (!window.AFRAME || !sceneEl) {
        throw new Error('A-Frame did not load');
    }
    if (!sceneEl.hasLoaded) {
        await new Promise((resolve) => sceneEl.addEventListener('loaded', resolve, { once: true }));
    }
    result.loadMs = Math.round(performance.now() - started);
    result.babiaRegistered = Boolean(window.AFRAME.components['babia-bars']);

    const boxes = document.getElementById('boxes');
    const side = Math.ceil(Math.sqrt(BOXES));
    for (let i = 0; i < BOXES; i += 1) {
        const box = document.createElement('a-box');
        const x = (i % side) - side / 2;
        const z = Math.floor(i / side) - side;
        const height = 0.2 + ((i * 37) % 23) / 10;
        box.setAttribute('position', `${x * 0.6} ${height / 2} ${z * 0.6}`);
        box.setAttribute('scale', `0.4 ${height} 0.4`);
        box.setAttribute('color', `hsl(${(i * 7) % 360}, 45%, 55%)`);
        box.setAttribute('animation', `property: rotation; to: 0 360 0; loop: true; dur: ${4000 + (i % 7) * 500}; easing: linear`);
        boxes.appendChild(box);
    }
    const chart = document.getElementById('chart');
    const data = Array.from({ length: 12 }, (_, i) => ({ name: `f${i}`, size: 1 + ((i * 5) % 9) }));
    chart.setAttribute('babia-bars', { data: JSON.stringify(data), x_axis: 'name', height: 'size', axis: false, chartHeight: 4 });

    await sleep(1000);
    result.boxes = boxes.children.length;
    result.babiaChartChildren = chart.children.length;
    result.webgl = webglInfo(sceneEl.renderer);
    result.canvas = { width: sceneEl.canvas.width, height: sceneEl.canvas.height };
    result.fps = await measureFps(FPS_WINDOW_MS);
    result.ok = result.boxes === BOXES && Boolean(result.webgl.version) && result.fps.frames > 0;
    result.totalMs = Math.round(performance.now() - started);
    return result;
}

async function send(result) {
    if (MODE === 'webview') {
        await window.__TAURI_INTERNALS__.invoke('scene_report', { result });
    } else {
        window.parent.postMessage({ codexrSpikeScene: result }, '*');
    }
}

run().then(send, (error) => send({ mode: MODE, ok: false, error: String((error && error.stack) || error) }));
