/**
 * The Code-XR city inside the chat (#1106, epic #1100): an MCP App view.
 * Hosts that render MCP Apps (Claude Desktop, claude.ai, VS Code Copilot,
 * Goose…) show it in a sandboxed iframe when the agent calls `show_city`.
 *
 * Everything is inline (this script, the ext-apps SDK, the styles), so the
 * view asks for no CSP grant: no CDN, no network. The data arrives with the
 * tool result (`structuredContent`); the view talks back only through the
 * host: `get_file_risk` for a clicked building, `focus_file` to fly the XR
 * scene to it, a chat message to ask the agent about it, and `openLink` for
 * the full XR scene on this computer.
 */
import { App } from '../../vendor/ext-apps/app-with-deps.js';
import { buildTree, heightOf, languageColour, layoutCity, pointInPolygon, project, rampColour, visibleSides } from './cityLayout.mjs';

const METRICS = {
    cc: { label: 'Max complexity', unit: '' },
    cog: { label: 'Cognitive complexity', unit: '' },
    loc: { label: 'Lines of code', unit: ' lines' },
    fn: { label: 'Functions', unit: '' },
};
const COLOURS = {
    mi: 'Maintainability',
    heat: 'Recent changes',
    lang: 'Language',
};

const state = {
    payload: null,
    layout: null,
    yaw: Math.PI / 4 - 0.35,
    zoom: 1,
    height: 'cc',
    colour: 'mi',
    hover: null,
    selected: null,
    polygons: [],
    canAct: false,
};

const $ = (id) => document.getElementById(id);
const canvas = $('city');
const ctx = canvas.getContext('2d');

const app = new App({ name: 'Code-XR city', version: '0.1.0' }, {}, { autoResize: true });

function setStatus(text) {
    $('status').textContent = text;
    $('status').hidden = !text;
}

function applyTheme(context) {
    const theme = context?.theme === 'light' ? 'light' : context?.theme === 'dark' ? 'dark' : null;
    if (theme) {
        document.documentElement.dataset.theme = theme;
    }
}

function maxOf(files, key) {
    return files.reduce((max, file) => Math.max(max, Number(file[key]) || 0), 0);
}

function colourOf(file) {
    if (state.colour === 'lang') {
        return languageColour(file.lang);
    }
    if (state.colour === 'heat') {
        return rampColour(Number(file.heat) || 0);
    }
    // The usual reading of the maintainability index: 85+ is easy to maintain, 20 or less is very hard.
    const mi = Number(file.mi);
    return Number.isFinite(mi) && mi > 0 ? rampColour((85 - mi) / 65) : 'hsl(210, 10%, 60%)';
}

function shade(colour, factor) {
    const match = /hsl\((\d+(?:\.\d+)?), (\d+(?:\.\d+)?)%, (\d+(?:\.\d+)?)%\)/.exec(colour);
    if (!match) {
        return colour;
    }
    return `hsl(${match[1]}, ${match[2]}%, ${Math.max(5, Math.min(95, Number(match[3]) * factor)).toFixed(0)}%)`;
}

function resize() {
    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(rect.width * ratio));
    canvas.height = Math.max(1, Math.round(rect.height * ratio));
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw();
}

function polygonOf(points) {
    return points.map((point) => ({ x: point.x, y: point.y }));
}

function fill(points, colour, stroke) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) {
        ctx.lineTo(point.x, point.y);
    }
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();
    if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.stroke();
    }
}

function boxFaces(x, z, w, d, y0, y1, view, sides) {
    const corners = [[x, z], [x + w, z], [x + w, z + d], [x, z + d]];
    const bottom = corners.map(([gx, gz]) => project(gx, gz, y0, view));
    const top = corners.map(([gx, gz]) => project(gx, gz, y1, view));
    const faces = [];
    // Side i joins corner i to corner i+1: north (z), east (x+w), south (z+d), west (x).
    for (let i = 0; i < 4; i++) {
        if (sides[i]) {
            const j = (i + 1) % 4;
            faces.push({ kind: i % 2 === 0 ? 'a' : 'b', points: [bottom[i], bottom[j], top[j], top[i]] });
        }
    }
    faces.push({ kind: 'top', points: top });
    return faces;
}

function draw() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    ctx.clearRect(0, 0, width, height);
    state.polygons = [];
    if (!state.layout) {
        return;
    }
    const styles = getComputedStyle(document.documentElement);
    const ground = styles.getPropertyValue('--ground').trim();
    const district = styles.getPropertyValue('--district').trim();
    const line = styles.getPropertyValue('--line').trim();
    const { size } = state.layout;
    const scale = (Math.min(width / (size * 1.75), height / (size * 1.25))) * state.zoom;
    const view = { size, yaw: state.yaw, scale, cx: width / 2, cy: height / 2 + size * 0.12 * scale };
    const sides = visibleSides(state.yaw);
    const files = state.payload.files;
    const tallest = maxOf(files, state.height);

    fill(boxFaces(0, 0, size, size, -8, 0, view, sides).find((face) => face.kind === 'top').points, ground, line);
    const plinths = state.layout.districts
        .map((d) => ({ d, depth: project(d.x + d.w / 2, d.y + d.h / 2, 0, view).depth }))
        .sort((a, b) => a.d.depth - b.d.depth || a.depth - b.depth);
    for (const { d } of plinths) {
        const lift = d.depth * 2.5;
        for (const face of boxFaces(d.x, d.y, d.w, d.h, lift - 2.5, lift, view, sides)) {
            fill(face.points, face.kind === 'top' ? district : shade(district, 0.85), line);
        }
    }
    const buildings = state.layout.buildings
        .map((b) => ({ b, depth: project(b.x + b.w / 2, b.y + b.h / 2, 0, view).depth }))
        .sort((a, b) => a.depth - b.depth);
    for (const { b } of buildings) {
        const base = b.depth * 2.5 - 2.5;
        const top = base + heightOf(b.file[state.height], tallest);
        const colour = colourOf(b.file);
        const isHover = state.hover === b.file.p;
        const isSelected = state.selected === b.file.p;
        const faces = boxFaces(b.x, b.y, b.w, b.h, base, top, view, sides);
        for (const face of faces) {
            const tone = face.kind === 'top' ? 1.12 : face.kind === 'a' ? 0.82 : 0.68;
            fill(face.points, shade(colour, tone), isSelected ? styles.getPropertyValue('--accent').trim() : isHover ? styles.getPropertyValue('--ink').trim() : line);
        }
        state.polygons.push({ file: b.file, faces: faces.map((face) => polygonOf(face.points)) });
    }
}

function fileAt(x, y) {
    for (let i = state.polygons.length - 1; i >= 0; i--) {
        if (state.polygons[i].faces.some((points) => pointInPolygon(x, y, points))) {
            return state.polygons[i].file;
        }
    }
    return null;
}

function formatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? (Number.isInteger(number) ? String(number) : number.toFixed(1)) : '–';
}

function showTooltip(file, x, y) {
    const tip = $('tooltip');
    if (!file) {
        tip.hidden = true;
        return;
    }
    tip.innerHTML = '';
    const title = document.createElement('strong');
    title.textContent = file.p;
    tip.append(title);
    const rows = [
        ['Lines of code', file.loc], ['Max complexity', file.cc], ['Cognitive', file.cog],
        ['Functions', file.fn], ['Maintainability', file.mi], ['Language', file.lang],
    ];
    for (const [label, value] of rows) {
        const row = document.createElement('div');
        row.textContent = `${label}: ${typeof value === 'string' ? value : formatNumber(value)}`;
        tip.append(row);
    }
    tip.hidden = false;
    const bounds = canvas.getBoundingClientRect();
    tip.style.left = `${Math.min(x + 14, bounds.width - tip.offsetWidth - 8)}px`;
    tip.style.top = `${Math.min(y + 14, bounds.height - tip.offsetHeight - 8)}px`;
}

function textOf(result) {
    return (result?.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n');
}

async function select(file) {
    state.selected = file ? file.p : null;
    draw();
    const panel = $('details');
    if (!file) {
        panel.hidden = true;
        return;
    }
    panel.hidden = false;
    $('detailsTitle').textContent = file.p;
    $('risk').textContent = 'Asking Code-XR for this file\'s risk…';
    $('focus').hidden = !state.canAct;
    try {
        const result = await app.callServerTool({ name: 'get_file_risk', arguments: { path: file.p } });
        if (state.selected === file.p) {
            $('risk').textContent = textOf(result) || 'No answer.';
        }
    } catch (error) {
        $('risk').textContent = `Could not ask Code-XR: ${error instanceof Error ? error.message : String(error)}`;
    }
    void app.updateModelContext({
        content: [{ type: 'text', text: `The person is looking at ${file.p} in the Code-XR city (max complexity ${formatNumber(file.cc)}, ${formatNumber(file.loc)} lines of code).` }],
    }).catch(() => undefined);
}

function renderLegend() {
    const legend = $('legend');
    legend.textContent = '';
    const label = document.createElement('span');
    label.textContent = `Height: ${METRICS[state.height].label} · Colour: ${COLOURS[state.colour]}`;
    legend.append(label);
    if (state.colour !== 'lang') {
        const bar = document.createElement('span');
        bar.className = 'ramp';
        bar.title = state.colour === 'mi' ? 'Maintainability index 85 or more → 20 or less' : 'Few recent changes → many';
        legend.append(bar);
    }
}

function render(payload) {
    state.payload = payload;
    state.selected = null;
    $('details').hidden = true;
    const files = Array.isArray(payload.files) ? payload.files : [];
    $('title').textContent = payload.project ? `Code-XR · ${payload.project}${payload.folder ? `/${payload.folder}` : ''}` : 'Code-XR city';
    const summary = [`${files.length} files`];
    if (payload.truncated) {
        summary.push(`${payload.truncated} smaller files not shown`);
    }
    if (payload.analysedAt) {
        summary.push(`analysed ${new Date(payload.analysedAt).toLocaleString()}`);
    }
    $('summary').textContent = summary.join(' · ');
    $('openXr').hidden = !payload.sceneUrl;
    state.canAct = Boolean(payload.canAct);
    state.layout = files.length ? layoutCity(buildTree(files)) : null;
    setStatus(files.length ? '' : 'The analysis has no files to show.');
    renderLegend();
    resize();
}

function wire() {
    let drag = null;
    canvas.addEventListener('pointerdown', (event) => {
        drag = { x: event.clientX, y: event.clientY, yaw: state.yaw, moved: false };
        canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
        const bounds = canvas.getBoundingClientRect();
        if (drag) {
            const dx = event.clientX - drag.x;
            if (Math.abs(dx) > 3) {
                drag.moved = true;
            }
            state.yaw = drag.yaw + dx * 0.01;
            draw();
            return;
        }
        const file = fileAt(event.clientX - bounds.left, event.clientY - bounds.top);
        if ((file?.p ?? null) !== state.hover) {
            state.hover = file?.p ?? null;
            draw();
        }
        canvas.style.cursor = file ? 'pointer' : 'grab';
        showTooltip(file, event.clientX - bounds.left, event.clientY - bounds.top);
    });
    canvas.addEventListener('pointerup', (event) => {
        const wasDrag = drag?.moved;
        drag = null;
        if (!wasDrag) {
            const bounds = canvas.getBoundingClientRect();
            void select(fileAt(event.clientX - bounds.left, event.clientY - bounds.top));
        }
    });
    canvas.addEventListener('pointerleave', () => {
        state.hover = null;
        showTooltip(null);
        draw();
    });
    canvas.addEventListener('wheel', (event) => {
        event.preventDefault();
        state.zoom = Math.max(0.5, Math.min(4, state.zoom * (event.deltaY < 0 ? 1.1 : 0.9)));
        draw();
    }, { passive: false });
    $('height').addEventListener('change', (event) => {
        state.height = event.target.value;
        renderLegend();
        draw();
    });
    $('colour').addEventListener('change', (event) => {
        state.colour = event.target.value;
        renderLegend();
        draw();
    });
    $('rotate').addEventListener('click', () => {
        state.yaw += Math.PI / 2;
        draw();
    });
    $('openXr').addEventListener('click', () => {
        if (state.payload?.sceneUrl) {
            void app.openLink({ url: state.payload.sceneUrl });
        }
    });
    $('focus').addEventListener('click', async () => {
        if (!state.selected) {
            return;
        }
        $('focus').disabled = true;
        try {
            await app.callServerTool({ name: 'focus_file', arguments: { path: state.selected, open: true } });
        } finally {
            $('focus').disabled = false;
        }
    });
    $('ask').addEventListener('click', () => {
        if (!state.selected) {
            return;
        }
        void app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: `Looking at ${state.selected} in the Code-XR city: what makes it risky, and what should I be careful about before changing it?` }],
        });
    });
    $('close').addEventListener('click', () => void select(null));
    new ResizeObserver(resize).observe(canvas);
}

app.ontoolresult = (result) => {
    if (result.isError || !result.structuredContent) {
        state.layout = null;
        draw();
        setStatus(textOf(result) || 'Code-XR could not build the city.');
        return;
    }
    render(result.structuredContent);
};
app.onhostcontextchanged = (context) => {
    applyTheme(context);
    draw();
};

wire();
renderLegend();
setStatus('Waiting for the analysis…');
app.connect().then(() => {
    applyTheme(app.getHostContext());
    draw();
}).catch((error) => setStatus(`Could not connect to the chat: ${error instanceof Error ? error.message : String(error)}`));

// For tests and debugging: the view's state, read-only.
window.__codexrCity = { state, render, fileAt };
