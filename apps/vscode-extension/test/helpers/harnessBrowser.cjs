/**
 * Chromium for the browser harnesses, offline (S15, #87).
 *
 * The scenes load A-Frame, BabiaXR and friends from CDNs. Each CDN URL is
 * answered from test/vendor/scene-libraries/ and every other non-local
 * request is aborted, so the harnesses run in CI and behind a firewall and a
 * harness can never depend on the network by accident.
 */
const path = require('node:path');

const VENDOR = path.join(__dirname, '..', 'vendor', 'scene-libraries');

/** [URL pattern, vendored file]: the versions the templates pin. */
const SCENE_LIBRARIES = [
    [/aframe\.io\/releases\/1\.7\.1\/aframe(?:\.min)?\.js/, 'aframe-1.7.1.min.js'],
    [/aframe-babia-components@1\.5\.0\//, 'aframe-babia-components-1.5.0.min.js'],
    [/aframe-extras@v?7\.5\.4\//, 'aframe-extras-7.5.4.min.js'],
    [/aframe-environment-component@1\.5\.0\//, 'aframe-environment-component-1.5.0.min.js'],
    [/aframe-geometry-merger-component@2\.0\.1\//, 'aframe-geometry-merger-component-2.0.1.min.js'],
    [/html2canvas\/1\.4\.1\/html2canvas(?:\.min)?\.js/, 'html2canvas-1.4.1.min.js'],
];

const LOCAL_URL = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/|file:|data:|blob:|about:)/;

function vendoredFileFor(url) {
    const hit = SCENE_LIBRARIES.find(([pattern]) => pattern.test(url));
    return hit ? path.join(VENDOR, hit[1]) : null;
}

/** Serves the scene libraries locally and blocks the rest of the internet. */
async function routeSceneLibraries(context) {
    await context.route((url) => !LOCAL_URL.test(url.href), (route) => {
        const file = vendoredFileFor(route.request().url());
        if (file) {
            return route.fulfill({ path: file, contentType: 'application/javascript' });
        }
        return route.abort('blockedbyclient');
    });
}

/** A-Frame 1.7.1's msdf edge, and the edge that survives SwiftShader. */
const MSDF_FWIDTH_EDGE = 'float alpha = clamp(sigDist / fwidth(sigDist) + 0.5, 0.0, 1.0);';
const MSDF_SOFTWARE_EDGE = 'float alpha = smoothstep(-0.06, 0.06, sigDist);';

/**
 * Page init script (runs in the page, before any of its scripts). Headless
 * Chromium renders WebGL through SwiftShader, whose fwidth() breaks A-Frame's
 * msdf text shader: glyphs come out as boxes, and small far text looks
 * doubled (#660, #671). A plain smoothstep edge reads the same on a real GPU
 * and survives the software renderer.
 *
 * A-Frame registers its shaders while its bundle evaluates and only then
 * publishes `globalThis.AFRAME`, so the patch hooks that assignment: every
 * registered shader carrying the fwidth edge is rewritten the moment A-Frame
 * appears, and registerShader is wrapped so a shader registered later (by a
 * runtime or a library) is rewritten too. It patches shader source, never a
 * font, so it holds whatever MSDF font a scene uses. Shipped scenes never
 * load it: only the harness browser adds it.
 */
function patchMsdfForSoftwareGl({ from, to }) {
    const patchShader = (entry) => {
        const proto = entry && entry.Shader && entry.Shader.prototype;
        if (proto && typeof proto.fragmentShader === 'string' && proto.fragmentShader.includes(from)) {
            proto.fragmentShader = proto.fragmentShader.split(from).join(to);
        }
    };
    const patchAframe = (aframe) => {
        if (!aframe || typeof aframe !== 'object' || aframe.__codexrMsdfPatched) { return; }
        Object.defineProperty(aframe, '__codexrMsdfPatched', { value: true });
        Object.values(aframe.shaders || {}).forEach(patchShader);
        const register = aframe.registerShader;
        if (typeof register === 'function') {
            aframe.registerShader = function registerShader(name, definition) {
                const shader = register.apply(this, arguments);
                patchShader(aframe.shaders && aframe.shaders[name]);
                return shader;
            };
        }
    };
    let current = globalThis.AFRAME;
    patchAframe(current);
    Object.defineProperty(globalThis, 'AFRAME', {
        configurable: true,
        enumerable: true,
        get() { return current; },
        set(value) { current = value; patchAframe(value); },
    });
}

/** Adds the msdf patch to every page the context opens. */
async function patchMsdfText(context) {
    await context.addInitScript(patchMsdfForSoftwareGl, { from: MSDF_FWIDTH_EDGE, to: MSDF_SOFTWARE_EDGE });
}

/**
 * `chromium.launch(options)`, with every context and page it opens routed
 * through routeSceneLibraries and, when headless (the default), given the
 * SwiftShader-safe msdf text patch. A headed browser draws on a real GPU and
 * is left untouched.
 */
async function launchHarnessChromium(chromium, options = {}) {
    const browser = await chromium.launch(options);
    const softwareGl = options.headless !== false;
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...args) => {
        const context = await newContext(...args);
        await routeSceneLibraries(context);
        if (softwareGl) { await patchMsdfText(context); }
        return context;
    };
    browser.newPage = async (...args) => {
        const context = await browser.newContext(...args);
        const page = await context.newPage();
        // A page from browser.newPage() owns its context: close them together.
        page.on('close', () => { context.close().catch(() => {}); });
        return page;
    };
    return browser;
}

module.exports = {
    MSDF_FWIDTH_EDGE,
    MSDF_SOFTWARE_EDGE,
    SCENE_LIBRARIES,
    VENDOR,
    launchHarnessChromium,
    patchMsdfForSoftwareGl,
    patchMsdfText,
    routeSceneLibraries,
    vendoredFileFor,
};
