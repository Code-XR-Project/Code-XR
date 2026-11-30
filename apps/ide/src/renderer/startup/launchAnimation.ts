import type { ProgressEvent } from '../../shared/api.ts';
import { el } from '../dom.ts';
import {
    ANALYSIS_PROGRESS_TITLE, buildingsToRaise, cameraAt, cameraPosition, cityFraction, clamp01, css, easeInOutSine, easeOutBack, easeOutCubic,
    ENTER_MS, EXIT_MS, FINISH_BEAT_MS, fitViewport, horizonY, itemAt, layoutCity, MAX_DURATION_MS, mix, parseColor, project, readAnalysisStep, RISE_MS, RISE_STAGGER_MS, SKIP_MS,
    type AnalysisStep, type Building, type Camera, type City, type Rgb, type ScreenBox, type Viewport,
} from './launchModel.ts';
import './launchAnimation.css';

/**
 * The launch animation (#403): while the first analysis of the folder the
 * IDE opened with runs, a full-window scene of the Code-XR ecosystem plays
 * over the workbench. A perspective grid floor recedes to a horizon, the
 * project's own files rise on it as the buildings of an XR city while the
 * analysis counts them, dependency arcs join them, and the Code-XR headset
 * resolves above it through its two lenses. It ends when the analysis does
 * (the lenses widen until the workbench shows through) or after
 * MAX_DURATION_MS; any key, click or touch skips it at once.
 *
 * Everything is a 2D canvas with a hand-rolled projection (launchModel.ts):
 * no WebGL (machines and CI without it), no dependency. Colours, fonts and
 * sizes are read from the design tokens, so both themes draw it. Nothing in
 * it takes the focus, and on the way out every listener, frame and node goes.
 */
export interface LaunchAnimationOptions {
    /** The folder's name; the title stays empty until it is known. */
    readonly projectName: Promise<string>;
    /** The folder's files (workspace paths); the city stands in with anonymous buildings until, or unless, they arrive. */
    readonly files: Promise<readonly string[]>;
    readonly logoUrl: string;
    readonly reducedMotion: boolean;
    readonly host?: HTMLElement;
}

export interface LaunchAnimation {
    /** A progress event of the core; only the analysis' own move the city. */
    progress(event: ProgressEvent): void;
    /** The analysis ended: the city completes, then the lenses open. */
    analysisEnded(ok: boolean): void;
    /** Removes it now (a quick fade). */
    skip(): void;
    /** Resolves once the overlay is gone. */
    readonly done: Promise<void>;
}

interface Palette {
    readonly bgTop: Rgb;
    readonly bgBottom: Rgb;
    readonly grid: Rgb;
    readonly accent: Rgb;
    readonly fg: Rgb;
    readonly muted: Rgb;
    readonly raised: Rgb;
    readonly line: Rgb;
    readonly tones: readonly Rgb[];
    readonly dark: boolean;
    readonly monoFont: string;
    readonly labelSize: string;
}

const FALLBACK: Rgb = { r: 47, g: 176, b: 255 };

function readPalette(): Palette {
    const style = getComputedStyle(document.documentElement);
    const token = (name: string): Rgb => parseColor(style.getPropertyValue(name)) ?? FALLBACK;
    const editor = token('--editor');
    const chrome = token('--chrome');
    const dark = (editor.r + editor.g + editor.b) / 3 < 128;
    const accent = token('--accent');
    return {
        bgTop: dark ? mix(chrome, token('--active'), 0.35) : mix(chrome, token('--active'), 0.5),
        bgBottom: dark ? mix(editor, chrome, 0.2) : editor,
        grid: dark ? mix(token('--line-strong'), accent, 0.45) : mix(token('--line-strong'), accent, 0.35),
        accent,
        fg: token('--fg'),
        muted: token('--muted'),
        raised: token('--raised'),
        line: token('--line'),
        // The metric colours of the XR city: mostly the accent, some purple, a few warm hot spots.
        tones: [accent, mix(accent, token('--fg'), dark ? 0.25 : 0.0), token('--symbol'), token('--warn'), token('--crit')],
        dark,
        monoFont: style.getPropertyValue('--font-mono').trim() || 'monospace',
        labelSize: style.getPropertyValue('--fs-xs').trim() || '11px',
    };
}

function toneColor(palette: Palette, tone: number): Rgb {
    // 62% accent, 18% light accent, 10% purple, 7% warn, 3% critical.
    const stops = [0.62, 0.8, 0.9, 0.97, 1];
    const index = stops.findIndex((stop) => tone < stop);
    return itemAt(palette.tones, index < 0 ? palette.tones.length - 1 : index);
}

/** The two lenses of the headset mark, as fractions of its square (icon.svg is 640 x 640). */
const LENSES = [{ x: 248 / 640, y: 316 / 640 }, { x: 397 / 640, y: 316 / 640 }] as const;
const LOGO_REVEAL_START_MS = 250;
const LOGO_REVEAL_MS = 1500;
const ARC_DRAW_MS = 900;
const LABEL_HOLD_MS = 1100;

export function playLaunchAnimation(options: LaunchAnimationOptions): LaunchAnimation {
    const host = options.host ?? document.body;
    const canvas = el('canvas', { className: 'launch-canvas', attrs: { 'aria-hidden': 'true' } });
    const mark = el('div', { className: 'launch-mark', attrs: { 'aria-hidden': 'true' } });
    const step = el('span', { className: 'launch-step', text: 'Starting the analysis...', attrs: { 'data-testid': 'launch-step' } });
    const percent = el('span', { className: 'launch-percent', attrs: { 'data-testid': 'launch-percent' } });
    const file = el('span', { className: 'launch-file' });
    const fill = el('div', { className: 'launch-bar-fill' });
    const bar = el('div', { className: 'launch-bar', attrs: { 'aria-hidden': 'true' } }, [fill]);
    const title = el('h1', { className: 'launch-project', attrs: { 'data-testid': 'launch-project' } });
    const announcement = el('p', { className: 'sr-only', attrs: { role: 'status' } });
    const topBlock = el('div', { className: 'launch-top' }, [
        mark,
        el('p', { className: 'launch-eyebrow', text: 'Entering XR' }),
        title,
        el('p', { className: 'launch-tagline', text: 'Building the city of your code' }),
    ]);
    const bottomBlock = el('div', { className: 'launch-bottom' }, [
        el('div', { className: 'launch-status' }, [step, file, percent]),
        bar,
        el('p', { className: 'launch-hint', attrs: { 'data-testid': 'launch-hint' } }, [
            el('span', { className: 'launch-key', text: 'Press any key' }),
            document.createTextNode(' or click to skip'),
        ]),
    ]);
    const overlay = el('div', { className: 'launch-overlay', attrs: { 'data-testid': 'launch-animation', 'data-state': 'entering' } }, [
        canvas,
        el('div', { className: 'launch-hud' }, [topBlock, bottomBlock]),
        announcement,
    ]);
    host.append(overlay);
    // One announcement, not one per progress tick.
    options.projectName.then((name) => {
        title.textContent = name;
        announcement.textContent = `Analysing ${name} in XR. Press any key or click to skip.`;
    }, () => {
        announcement.textContent = 'Analysing the project in XR. Press any key or click to skip.';
    });

    const context = canvas.getContext('2d');
    let palette = readPalette();
    let city: City = layoutCity([]);
    const risenAt = new Map<number, number>();
    let lastStep: AnalysisStep | null = null;
    let currentFile: string | null = null;
    /** The label over the city: which building, which file, since when. */
    let beacon: { index: number; text: string; since: number } | null = null;
    let finishedAt: number | null = null;
    let exitStartedAt: number | null = null;
    let exitKind: 'lenses' | 'fade' = 'fade';
    let removed = false;
    let frame = 0;
    const startedAt = performance.now();
    let resolveDone: () => void = () => undefined;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });

    let logo: HTMLCanvasElement | null = null;
    let logoSource: HTMLImageElement | null = null;
    const image = new Image();
    image.decoding = 'async';
    image.addEventListener('load', () => {
        logoSource = image;
        logo = tintLogo(image, palette.fg);
        draw();
    });
    image.src = options.logoUrl;

    options.files.then((files) => {
        if (removed || files.length === 0) {
            return;
        }
        // Keep what already stands: the same count rises again in the real city.
        const standing = risenAt.size;
        city = layoutCity(files);
        beacon = null;
        risenAt.clear();
        const now = performance.now();
        for (const index of buildingsToRaise(city, new Set(), standing, null)) {
            risenAt.set(index, now - RISE_MS);
        }
        draw();
    }, () => undefined);

    // ------------------------------------------------------------ input

    const onKey = (event: KeyboardEvent): void => {
        // A shortcut still runs (Ctrl+P, Cmd+Q...); a plain key only skips.
        if (!event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault();
            event.stopPropagation();
        }
        skip();
    };
    const onPointer = (event: Event): void => {
        event.preventDefault();
        event.stopPropagation();
        skip();
    };
    window.addEventListener('keydown', onKey, true);
    overlay.addEventListener('pointerdown', onPointer);
    overlay.addEventListener('wheel', onPointer, { passive: false });
    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
    const onScheme = (): void => {
        palette = readPalette();
        if (logoSource) {
            logo = tintLogo(logoSource, palette.fg);
        }
        draw();
    };
    colorScheme.addEventListener('change', onScheme);
    const resize = new ResizeObserver(() => {
        sizeCanvas();
        draw();
    });
    resize.observe(overlay);

    // ------------------------------------------------------------ state

    function setStep(next: AnalysisStep): void {
        lastStep = next;
        step.textContent = next.text;
        if (next.counted) {
            percent.textContent = `${Math.round(next.counted.percent)}%`;
            fill.style.transform = `scaleX(${clamp01(next.counted.percent / 100)})`;
            if (next.counted.file && next.counted.file !== currentFile) {
                currentFile = next.counted.file;
                file.textContent = next.counted.file;
            }
        }
    }

    function raiseDue(now: number): void {
        const elapsed = now - startedAt;
        const fraction = cityFraction(lastStep?.counted ?? null, elapsed, finishedAt !== null);
        const target = fraction * city.buildings.length;
        const due = buildingsToRaise(city, new Set(risenAt.keys()), target, currentFile);
        // A wave, not a wall: each one starts a little after the one before (the last one queued, if any).
        let latest = Math.max(now, ...[...risenAt.values()].filter((t) => t > now));
        const stagger = finishedAt !== null ? RISE_STAGGER_MS / 2 : RISE_STAGGER_MS;
        for (const index of due) {
            const start = options.reducedMotion ? now - RISE_MS : latest;
            risenAt.set(index, start);
            latest += stagger;
        }
    }

    function progress(event: ProgressEvent): void {
        if (removed || exitStartedAt !== null || event.title !== ANALYSIS_PROGRESS_TITLE) {
            return;
        }
        if (event.done) {
            // Every file is measured: the whole city stands while the scene is generated, and no file is named any more.
            setStep({ text: 'Generating the XR scene...', counted: lastStep?.counted ? { ...lastStep.counted, percent: 100, current: lastStep.counted.total, file: null } : null });
            currentFile = null;
            file.textContent = '';
            percent.textContent = '100%';
            fill.style.transform = 'scaleX(1)';
            return;
        }
        const next = readAnalysisStep(event.message);
        if (next) {
            setStep(next);
        }
        if (options.reducedMotion) {
            raiseDue(performance.now());
            draw();
        }
    }

    function analysisEnded(ok: boolean): void {
        if (removed || exitStartedAt !== null || finishedAt !== null) {
            return;
        }
        if (!ok) {
            step.textContent = 'The analysis did not finish';
            startExit('fade');
            return;
        }
        finishedAt = performance.now();
        step.textContent = 'Scene ready';
        file.textContent = '';
        currentFile = null;
        percent.textContent = '100%';
        fill.style.transform = 'scaleX(1)';
        overlay.dataset.state = 'ready';
        if (options.reducedMotion) {
            startExit('fade');
        }
    }

    function skip(): void {
        if (exitStartedAt !== null && exitKind === 'fade') {
            return;
        }
        startExit('fade', SKIP_MS);
    }

    let exitDuration = EXIT_MS;
    function startExit(kind: 'lenses' | 'fade', duration = kind === 'lenses' ? EXIT_MS : SKIP_MS * 2): void {
        if (removed) {
            return;
        }
        exitKind = kind;
        exitDuration = duration;
        exitStartedAt = performance.now();
        overlay.dataset.state = 'leaving';
        // From here on, nothing of it can be clicked: the workbench takes the next input.
        overlay.style.pointerEvents = 'none';
        window.removeEventListener('keydown', onKey, true);
        if (options.reducedMotion) {
            remove();
            return;
        }
        if (kind === 'fade') {
            overlay.style.transition = `opacity ${duration}ms ease-out`;
            overlay.style.opacity = '0';
        } else {
            overlay.classList.add('is-lens-exit');
        }
        schedule();
    }

    function remove(): void {
        if (removed) {
            return;
        }
        removed = true;
        cancelAnimationFrame(frame);
        window.removeEventListener('keydown', onKey, true);
        colorScheme.removeEventListener('change', onScheme);
        resize.disconnect();
        overlay.remove();
        resolveDone();
    }

    // ------------------------------------------------------------ drawing

    let width = 0;
    let height = 0;
    let dpr = 1;
    function sizeCanvas(): void {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        width = overlay.clientWidth;
        height = overlay.clientHeight;
        canvas.width = Math.max(1, Math.round(width * dpr));
        canvas.height = Math.max(1, Math.round(height * dpr));
        measureCityBox();
    }

    /** The screen between the title and the status, where the city stands. */
    let cityBox: ScreenBox = { left: 0, top: 0, right: 0, bottom: 0 };
    /** Where the mark sits, measured with the layout (never mid-exit, when the zoom moves it). */
    let markBox = { left: 0, top: 0, size: 0 };
    function measureCityBox(): void {
        const own = overlay.getBoundingClientRect();
        const above = topBlock.getBoundingClientRect();
        const below = bottomBlock.getBoundingClientRect();
        const markRect = mark.getBoundingClientRect();
        markBox = { left: markRect.left - own.left, top: markRect.top - own.top, size: markRect.width };
        cityBox = {
            left: width * 0.16,
            right: width * 0.84,
            top: above.bottom - own.top + height * 0.05,
            bottom: below.top - own.top - height * 0.035,
        };
    }

    function draw(): void {
        if (!context || removed || width === 0) {
            return;
        }
        const now = performance.now();
        const elapsed = now - startedAt;
        raiseDue(now);
        const camera = cameraAt(elapsed, city.radius, options.reducedMotion);
        // Fit the city between the words: a wide project zooms out rather than spilling over them.
        const fitted = fitViewport(city, camera, cityBox, height * 1.6);
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        const intro = options.reducedMotion ? 1 : easeOutCubic(elapsed / 1100);
        drawBackground(context, camera, fitted, intro);
        drawGrid(context, camera, fitted, intro);
        drawNearFog(context);
        drawDistricts(context, camera, fitted, intro);
        drawBuildings(context, camera, fitted, now);
        drawArcs(context, camera, fitted, now);
        drawBeacon(context, camera, fitted, now);
        drawLogo(context, elapsed);
        if (exitStartedAt !== null && exitKind === 'lenses') {
            applyLensMask(now);
        }
    }

    function drawBackground(ctx: CanvasRenderingContext2D, camera: Camera, v: Viewport, intro: number): void {
        const horizon = horizonY(camera, v);
        const sky = ctx.createLinearGradient(0, 0, 0, height);
        sky.addColorStop(0, css(palette.bgTop, 0.97));
        sky.addColorStop(clamp01(horizon / height), css(mix(palette.bgTop, palette.bgBottom, 0.5), 0.97));
        sky.addColorStop(1, css(palette.bgBottom, 0.98));
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, width, height);
        // The horizon's haze: a thin band of the accent, as light gathering at the far end of the floor.
        const haze = ctx.createLinearGradient(0, horizon - height * 0.16, 0, horizon + height * 0.12);
        const strength = (palette.dark ? 0.16 : 0.1) * intro;
        haze.addColorStop(0, css(palette.accent, 0));
        haze.addColorStop(0.62, css(palette.accent, strength));
        haze.addColorStop(1, css(palette.accent, 0));
        ctx.fillStyle = haze;
        ctx.fillRect(0, horizon - height * 0.16, width, height * 0.28);
        // A pool of light on the floor under the city.
        const centre = project(0, 0, 0, camera, v);
        if (centre) {
            const radius = Math.max(width, height) * 0.42;
            const pool = ctx.createRadialGradient(centre.x, centre.y, 0, centre.x, centre.y, radius);
            pool.addColorStop(0, css(palette.accent, (palette.dark ? 0.1 : 0.07) * intro));
            pool.addColorStop(1, css(palette.accent, 0));
            ctx.save();
            ctx.translate(centre.x, centre.y);
            ctx.scale(1, 0.42);
            ctx.translate(-centre.x, -centre.y);
            ctx.fillStyle = pool;
            ctx.fillRect(centre.x - radius, centre.y - radius, radius * 2, radius * 2);
            ctx.restore();
        }
    }

    function drawGrid(ctx: CanvasRenderingContext2D, camera: Camera, v: Viewport, intro: number): void {
        const extent = Math.ceil(city.radius * 4.2);
        const spacing = city.radius > 10 ? 2 : 1;
        const reach = extent * intro;
        const far = camera.distance + extent;
        const buckets: Path2D[] = Array.from({ length: 6 }, () => new Path2D());
        const segment = (x1: number, z1: number, x2: number, z2: number): void => {
            const mx = (x1 + x2) / 2;
            const mz = (z1 + z2) / 2;
            if (Math.hypot(mx, mz) > reach) {
                return;
            }
            const a = project(x1, 0, z1, camera, v);
            const b = project(x2, 0, z2, camera, v);
            if (!a || !b) {
                return;
            }
            const fade = 1 - clamp01((a.depth + b.depth) / 2 / far);
            const bucket = Math.min(buckets.length - 1, Math.floor(fade * fade * buckets.length));
            const path = itemAt(buckets, bucket);
            path.moveTo(a.x, a.y);
            path.lineTo(b.x, b.y);
        };
        for (let i = -extent; i <= extent; i += spacing) {
            for (let j = -extent; j < extent; j += spacing) {
                segment(i, j, i, j + spacing);
                segment(j, i, j + spacing, i);
            }
        }
        ctx.lineWidth = 1;
        buckets.forEach((path, index) => {
            ctx.strokeStyle = css(palette.grid, ((index + 1) / buckets.length) * (palette.dark ? 0.55 : 0.6));
            ctx.stroke(path);
        });
    }

    /** The floor fades towards the viewer too, so the status line reads over calm ground. */
    function drawNearFog(ctx: CanvasRenderingContext2D): void {
        const from = Math.max(0, cityBox.bottom - height * 0.04);
        const fog = ctx.createLinearGradient(0, from, 0, height);
        fog.addColorStop(0, css(palette.bgBottom, 0));
        fog.addColorStop(0.55, css(palette.bgBottom, 0.82));
        fog.addColorStop(1, css(palette.bgBottom, 0.95));
        ctx.fillStyle = fog;
        ctx.fillRect(0, from, width, height - from);
    }

    function drawDistricts(ctx: CanvasRenderingContext2D, camera: Camera, v: Viewport, intro: number): void {
        const alpha = clamp01((intro - 0.3) / 0.7);
        if (alpha <= 0) {
            return;
        }
        for (const district of city.districts) {
            const corners = [
                project(district.x - district.w / 2, 0.02, district.z - district.d / 2, camera, v),
                project(district.x + district.w / 2, 0.02, district.z - district.d / 2, camera, v),
                project(district.x + district.w / 2, 0.02, district.z + district.d / 2, camera, v),
                project(district.x - district.w / 2, 0.02, district.z + district.d / 2, camera, v),
            ];
            if (!tracePolygon(ctx, corners)) {
                continue;
            }
            ctx.fillStyle = css(palette.dark ? mix(palette.raised, palette.accent, 0.08) : mix(palette.raised, palette.accent, 0.06), 0.72 * alpha);
            ctx.fill();
            ctx.strokeStyle = css(palette.accent, 0.38 * alpha);
            ctx.lineWidth = 1;
            ctx.stroke();
        }
    }

    function heightOf(index: number, now: number): number {
        const start = risenAt.get(index);
        if (start === undefined || start > now) {
            return 0;
        }
        return itemAt(city.buildings, index).h * easeOutBack((now - start) / RISE_MS);
    }

    function drawBuildings(ctx: CanvasRenderingContext2D, camera: Camera, v: Viewport, now: number): void {
        const eye = cameraPosition(camera);
        const standing = [...risenAt.keys()]
            .map((index) => ({ index, building: itemAt(city.buildings, index), h: heightOf(index, now) }))
            .filter((entry) => entry.h > 0.001)
            .map((entry) => ({ ...entry, depth: Math.hypot(entry.building.x - eye.x, entry.building.z - eye.z) }))
            .sort((a, b) => b.depth - a.depth);
        for (const { index, building, h } of standing) {
            drawBox(ctx, camera, v, eye, building, h, toneColor(palette, building.tone), clamp01((now - (risenAt.get(index) ?? now)) / RISE_MS));
        }
    }

    function drawBox(ctx: CanvasRenderingContext2D, camera: Camera, v: Viewport, eye: { x: number; y: number; z: number }, b: Building, h: number, base: Rgb, grown: number): void {
        const x0 = b.x - b.w / 2;
        const x1 = b.x + b.w / 2;
        const z0 = b.z - b.d / 2;
        const z1 = b.z + b.d / 2;
        const p = (x: number, y: number, z: number) => project(x, y, z, camera, v);
        const quad = (points: ReturnType<typeof p>[], fill: string, stroke?: string): void => {
            if (!tracePolygon(ctx, points)) {
                return;
            }
            ctx.fillStyle = fill;
            ctx.fill();
            if (stroke) {
                ctx.strokeStyle = stroke;
                ctx.stroke();
            }
        };
        // Light from above: the roof is the lightest face, the two sides step down. On a light floor the sides darken towards the text colour instead of the floor.
        const shadeTo = palette.dark ? palette.bgBottom : palette.fg;
        const [sideX, sideZ] = palette.dark ? [0.38, 0.58] : [0.12, 0.3];
        const roofColor = palette.dark ? mix(base, palette.fg, 0.18) : mix(base, palette.bgBottom, 0.35);
        const edge = css(mix(base, palette.fg, palette.dark ? 0.55 : 0.1), 0.55 + 0.35 * (1 - grown));
        ctx.lineWidth = 0.8;
        // The two side faces the camera sees, then the roof.
        if (eye.x > x1) {
            quad([p(x1, 0, z0), p(x1, 0, z1), p(x1, h, z1), p(x1, h, z0)], css(mix(base, shadeTo, sideX)));
        } else if (eye.x < x0) {
            quad([p(x0, 0, z0), p(x0, 0, z1), p(x0, h, z1), p(x0, h, z0)], css(mix(base, shadeTo, sideX)));
        }
        if (eye.z > z1) {
            quad([p(x0, 0, z1), p(x1, 0, z1), p(x1, h, z1), p(x0, h, z1)], css(mix(base, shadeTo, sideZ)));
        } else if (eye.z < z0) {
            quad([p(x0, 0, z0), p(x1, 0, z0), p(x1, h, z0), p(x0, h, z0)], css(mix(base, shadeTo, sideZ)));
        }
        quad([p(x0, h, z0), p(x1, h, z0), p(x1, h, z1), p(x0, h, z1)], css(roofColor), edge);
    }

    function roof(index: number, now: number): { x: number; y: number; z: number } | null {
        const h = heightOf(index, now);
        if (h <= 0.001) {
            return null;
        }
        const b = itemAt(city.buildings, index);
        return { x: b.x, y: h, z: b.z };
    }

    function drawArcs(ctx: CanvasRenderingContext2D, camera: Camera, v: Viewport, now: number): void {
        ctx.lineWidth = 1.2;
        for (const arc of city.arcs) {
            const a = roof(arc.from, now);
            const b = roof(arc.to, now);
            if (!a || !b) {
                continue;
            }
            const since = Math.max(risenAt.get(arc.from) ?? now, risenAt.get(arc.to) ?? now) + RISE_MS;
            const drawn = options.reducedMotion ? 1 : easeInOutSine((now - since) / ARC_DRAW_MS);
            if (drawn <= 0) {
                continue;
            }
            const lift = Math.max(a.y, b.y) + Math.hypot(a.x - b.x, a.z - b.z) * 0.45;
            const steps = 24;
            const last = Math.max(1, Math.round(steps * drawn));
            ctx.beginPath();
            let started = false;
            for (let s = 0; s <= last; s++) {
                const t = s / steps;
                const k = 1 - t;
                const x = k * k * a.x + 2 * k * t * ((a.x + b.x) / 2) + t * t * b.x;
                const y = k * k * a.y + 2 * k * t * lift + t * t * b.y;
                const z = k * k * a.z + 2 * k * t * ((a.z + b.z) / 2) + t * t * b.z;
                const point = project(x, y, z, camera, v);
                if (!point) {
                    started = false;
                    continue;
                }
                if (started) {
                    ctx.lineTo(point.x, point.y);
                } else {
                    ctx.moveTo(point.x, point.y);
                    started = true;
                }
            }
            ctx.strokeStyle = css(palette.accent, palette.dark ? 0.7 : 0.65);
            ctx.stroke();
            // The nodes of the graph: a dot on each roof it joins.
            for (const end of drawn >= 1 ? [a, b] : [a]) {
                const point = project(end.x, end.y, end.z, camera, v);
                if (point) {
                    ctx.beginPath();
                    ctx.arc(point.x, point.y, 2.2, 0, Math.PI * 2);
                    ctx.fillStyle = css(palette.accent, 0.95);
                    ctx.fill();
                }
            }
        }
    }

    /** The file being analysed: a label on a stem over its building, as the XR scenes label what you point at. */
    function drawBeacon(ctx: CanvasRenderingContext2D, camera: Camera, v: Viewport, now: number): void {
        if (!currentFile || finishedAt !== null) {
            return;
        }
        // The backend names tens of files a second: the label holds each one long enough to read.
        if (!beacon || now - beacon.since >= LABEL_HOLD_MS || heightOf(beacon.index, now) <= 0.001) {
            const index = pickBeacon(now);
            if (index === null) {
                return;
            }
            if (!beacon || beacon.index !== index || beacon.text !== currentFile) {
                beacon = { index, text: currentFile, since: now };
            }
        }
        const top = roof(beacon.index, now);
        if (!top) {
            return;
        }
        const base = project(top.x, top.y, top.z, camera, v);
        const tip = project(top.x, top.y + 1.1, top.z, camera, v);
        if (!base || !tip) {
            return;
        }
        ctx.save();
        ctx.globalAlpha = options.reducedMotion ? 1 : clamp01((now - beacon.since) / 180);
        ctx.strokeStyle = css(palette.fg, 0.7);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(base.x, base.y);
        ctx.lineTo(tip.x, tip.y);
        ctx.stroke();
        ctx.font = `${palette.labelSize} ${palette.monoFont}`;
        const text = beacon.text.length > 40 ? `${beacon.text.slice(0, 37)}...` : beacon.text;
        const textWidth = ctx.measureText(text).width;
        const padX = 7;
        const boxH = 20;
        const boxX = Math.min(Math.max(8, tip.x - textWidth / 2 - padX), width - textWidth - padX * 2 - 8);
        const boxY = tip.y - boxH;
        ctx.fillStyle = css(palette.raised, 0.92);
        ctx.strokeStyle = css(palette.accent, 0.8);
        ctx.beginPath();
        ctx.roundRect(boxX, boxY, textWidth + padX * 2, boxH, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = css(palette.fg);
        ctx.textBaseline = 'middle';
        ctx.fillText(text, boxX + padX, boxY + boxH / 2 + 0.5);
        ctx.restore();
    }

    /**
     * The building the label stands on: the file's own when the sampled city
     * has it, else the one that rose last (each building stands for a few files).
     */
    function pickBeacon(now: number): number | null {
        const named = city.buildings.findIndex((b) => b.name === currentFile);
        if (named >= 0 && heightOf(named, now) > 0.2) {
            return named;
        }
        let latest: number | null = null;
        let latestStart = -Infinity;
        for (const [index, start] of risenAt) {
            if (start <= now - RISE_MS / 2 && start > latestStart) {
                latest = index;
                latestStart = start;
            }
        }
        return latest;
    }

    /** The headset mark, revealed through its own two lenses. */
    function drawLogo(ctx: CanvasRenderingContext2D, elapsed: number): void {
        if (!logo) {
            return;
        }
        const { left, top, size } = markBox;
        if (size <= 0) {
            return;
        }
        const t = options.reducedMotion ? 1 : clamp01((elapsed - LOGO_REVEAL_START_MS) / LOGO_REVEAL_MS);
        if (t <= 0) {
            return;
        }
        const grow = easeOutCubic(t);
        const radius = size * 0.45 * grow;
        ctx.save();
        ctx.beginPath();
        for (const lens of LENSES) {
            ctx.moveTo(left + lens.x * size + radius, top + lens.y * size);
            ctx.arc(left + lens.x * size, top + lens.y * size, radius, 0, Math.PI * 2);
        }
        ctx.clip();
        ctx.drawImage(logo, left, top, size, size);
        ctx.restore();
        // The lens rims, while they open.
        if (t < 1) {
            ctx.strokeStyle = css(palette.accent, 0.85 * (1 - t));
            ctx.lineWidth = 1.5;
            for (const lens of LENSES) {
                ctx.beginPath();
                ctx.arc(left + lens.x * size, top + lens.y * size, Math.max(0.5, radius), 0, Math.PI * 2);
                ctx.stroke();
            }
        }
    }

    /**
     * "Putting the headset on": the scene moves towards the mark while its two
     * lenses open into holes the workbench shows through, then widen past the
     * window's corners. Measured once, before the zoom moves the mark.
     */
    let lensGeometry: { lx: number; rx: number; y: number; size: number } | null = null;
    function applyLensMask(now: number): void {
        if (!lensGeometry) {
            lensGeometry = {
                lx: markBox.left + LENSES[0].x * markBox.size,
                rx: markBox.left + LENSES[1].x * markBox.size,
                y: markBox.top + LENSES[0].y * markBox.size,
                size: markBox.size,
            };
            overlay.style.setProperty('--lens-lx', `${lensGeometry.lx}px`);
            overlay.style.setProperty('--lens-rx', `${lensGeometry.rx}px`);
            overlay.style.setProperty('--lens-y', `${lensGeometry.y}px`);
            overlay.style.transformOrigin = `${(lensGeometry.lx + lensGeometry.rx) / 2}px ${lensGeometry.y}px`;
        }
        const p = clamp01((now - (exitStartedAt ?? now)) / exitDuration);
        const inCubic = p * p * p;
        const reach = Math.hypot(width, height);
        overlay.style.setProperty('--lens-r', `${lensGeometry.size * 0.2 * easeOutCubic(p * 4) + reach * inCubic}px`);
        overlay.style.transform = `scale(${1 + 1.2 * easeInOutSine(p)})`;
        overlay.style.opacity = String(1 - clamp01((p - 0.65) / 0.35));
    }

    // ------------------------------------------------------------ the clock

    function tick(): void {
        frame = 0;
        if (removed) {
            return;
        }
        const now = performance.now();
        const elapsed = now - startedAt;
        if (exitStartedAt === null) {
            if (finishedAt !== null && now - finishedAt >= FINISH_BEAT_MS) {
                startExit('lenses');
            } else if (elapsed >= MAX_DURATION_MS) {
                startExit('lenses');
            }
        } else if (now - exitStartedAt >= exitDuration) {
            remove();
            return;
        }
        if (overlay.dataset.state === 'entering' && elapsed >= ENTER_MS) {
            overlay.dataset.state = 'running';
        }
        draw();
        schedule();
    }

    function schedule(): void {
        if (!removed && frame === 0 && !options.reducedMotion) {
            frame = requestAnimationFrame(tick);
        }
    }

    sizeCanvas();
    if (options.reducedMotion) {
        overlay.dataset.state = 'running';
        draw();
        // Without motion there is no clock: the static frame stays until the analysis ends, a skip, or the maximum.
        window.setTimeout(() => {
            if (!removed && exitStartedAt === null) {
                startExit('fade');
            }
        }, MAX_DURATION_MS);
    } else {
        schedule();
    }

    return { progress, analysisEnded, skip, done };
}

/** Starts a closed path through the points; false (nothing traced) when one is behind the camera. */
function tracePolygon(ctx: CanvasRenderingContext2D, points: readonly ({ readonly x: number; readonly y: number } | null)[]): boolean {
    const visible = points.filter((point): point is { readonly x: number; readonly y: number } => point !== null);
    if (visible.length !== points.length || visible.length === 0) {
        return false;
    }
    ctx.beginPath();
    visible.forEach((point, i) => (i === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
    ctx.closePath();
    return true;
}

/** The black SVG mark, recoloured to the text colour once, so drawing it each frame is one drawImage. */
function tintLogo(image: HTMLImageElement, color: Rgb): HTMLCanvasElement {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
        ctx.drawImage(image, 0, 0, size, size);
        ctx.globalCompositeOperation = 'source-in';
        ctx.fillStyle = css(color);
        ctx.fillRect(0, 0, size, size);
    }
    return canvas;
}
