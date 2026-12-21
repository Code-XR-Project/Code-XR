// Visual polish V1: the renderer's stylesheets take colours, type sizes,
// radii and shadows from the design tokens declared at the top of styles.css.
// A raw value anywhere else is how the workbench drifted into eleven font
// sizes and nine radii; this test keeps it from drifting back.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const RENDERER = join(import.meta.dirname, '..', 'src', 'renderer');

function cssFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
            return name === 'public' ? [] : cssFiles(path);
        }
        return name.endsWith('.css') ? [path] : [];
    });
}

/** The token blocks: `:root { ... }` and the preference overrides `:root[data-...] { ... }`, also inside the light-theme media query. */
function withoutTokenBlocks(css: string): string {
    return css.replace(/:root(\[[^\]]*\])*\s*\{[^}]*\}/g, (block) => '\n'.repeat(block.split('\n').length - 1));
}

function withoutComments(css: string): string {
    return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => '\n'.repeat(comment.split('\n').length - 1));
}

interface Hit { file: string; line: number; text: string }

function scan(pattern: RegExp, allow: (line: string) => boolean = () => false): Hit[] {
    const hits: Hit[] = [];
    for (const file of cssFiles(RENDERER)) {
        const lines = withoutTokenBlocks(withoutComments(readFileSync(file, 'utf8'))).split('\n');
        lines.forEach((text, index) => {
            if (pattern.test(text) && !allow(text)) {
                hits.push({ file: relative(RENDERER, file), line: index + 1, text: text.trim() });
            }
        });
    }
    return hits;
}

const report = (hits: Hit[]): string => hits.map((hit) => `${hit.file}:${hit.line}  ${hit.text}`).join('\n');

describe('design tokens (visual polish V1)', () => {
    it('finds the stylesheets', () => {
        assert.ok(cssFiles(RENDERER).length >= 6);
    });

    it('declares every token it relies on, in both themes where it changes', () => {
        const css = readFileSync(join(RENDERER, 'styles.css'), 'utf8');
        for (const token of ['--fs-xs', '--fs-sm', '--fs-md', '--radius', '--radius-pill', '--shadow-md', '--font-mono', '--control-h', '--button-bg', '--on-accent', '--ok', '--line-strong']) {
            assert.match(css, new RegExp(`${token}:`), `${token} is not declared`);
        }
        const light = css.slice(css.indexOf('@media (prefers-color-scheme: light)'));
        for (const token of ['--ok', '--button-bg', '--line-strong', '--shadow-md', '--on-warn']) {
            assert.match(light, new RegExp(`${token}:`), `${token} has no light-theme value`);
        }
    });

    it('uses no hex colour outside the token blocks', () => {
        assert.deepEqual(scan(/#[0-9a-f]{3,8}\b/i), [], report(scan(/#[0-9a-f]{3,8}\b/i)));
    });

    it('uses no px font size outside the type scale (icon glyphs excepted)', () => {
        const hits = scan(/font(-size)?:\s*\d+(\.\d+)?px/, (line) => /glyph/.test(line));
        assert.deepEqual(hits, [], report(hits));
    });

    it('uses no px border radius outside the radius scale', () => {
        const hits = scan(/border-radius:\s*\d+(\.\d+)?px/);
        assert.deepEqual(hits, [], report(hits));
    });

    it('draws shadows only from the elevation tokens', () => {
        const hits = scan(/box-shadow:[^;]*rgba?\(/);
        assert.deepEqual(hits, [], report(hits));
    });

    it('writes the monospace stack once', () => {
        const hits = scan(/Consolas|Menlo/);
        assert.deepEqual(hits, [], report(hits));
    });

    it('gives every text token 4.5:1 on every surface it is drawn on, in both themes (O13)', () => {
        const failures: string[] = [];
        for (const [theme, tokens] of Object.entries(themeTokens())) {
            const pairs: Array<[string, string]> = [
                ...TEXT_TOKENS.flatMap((text) => SURFACES.map((surface): [string, string] => [text, surface])),
                ...FILLED_PAIRS,
            ];
            for (const [text, background] of pairs) {
                const fg = tokens[text];
                const bg = tokens[background];
                assert.ok(fg && bg, `${theme}: ${text} or ${background} is not declared`);
                const ratio = contrast(fg, bg);
                if (ratio < 4.5) {
                    failures.push(`${theme}: ${text} ${fg} on ${background} ${bg} = ${ratio.toFixed(2)}:1`);
                }
            }
        }
        assert.deepEqual(failures, [], failures.join('\n'));
    });

    it('keeps every accent preset readable: accent text on every surface, button text on its fill (#852)', () => {
        const css = withoutComments(readFileSync(join(RENDERER, 'styles.css'), 'utf8'));
        const themes = themeTokens();
        const failures: string[] = [];
        const presets = [...css.matchAll(/:root\[data-accent='(\w+)'\]\s*\{([^}]*)\}/g)];
        assert.ok(presets.length >= 10, 'five presets in each theme');
        for (const match of presets) {
            // A preset inside a block (the light media query) is the light one.
            const before = css.slice(0, match.index ?? 0);
            const depth = (before.match(/\{/g) ?? []).length - (before.match(/\}/g) ?? []).length;
            const theme = depth > 0 ? 'light' : 'dark';
            const own = Object.fromEntries([...(match[2] ?? '').matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1] ?? '', (m[2] ?? '').toLowerCase()]));
            const tokens = { ...themes[theme], ...own };
            const pairs: Array<[string, string]> = [
                ...SURFACES.map((surface): [string, string] => ['--accent', surface]),
                ['--on-accent', '--button-bg'],
                ['--on-accent', '--button-hover'],
            ];
            for (const [text, background] of pairs) {
                const ratio = contrast(tokens[text] ?? '', tokens[background] ?? '');
                if (ratio < 4.5) {
                    failures.push(`${theme} ${match[1]}: ${text} on ${background} = ${ratio.toFixed(2)}:1`);
                }
            }
        }
        assert.deepEqual(failures, [], failures.join('\n'));
    });

    it('draws a global focus-visible ring from the accent token (O13)', () => {
        const css = withoutComments(readFileSync(join(RENDERER, 'styles.css'), 'utf8'));
        const rule = /(^|\n)\s*(:where\(:focus-visible[^{]*\)|:focus-visible)\s*\{([^}]*)\}/.exec(css);
        assert.ok(rule, 'no global :focus-visible rule in styles.css');
        assert.match(rule[3] ?? '', /outline:\s*1px solid var\(--accent\)/);
        // Monaco and xterm focus hidden textareas; a ring there would draw over the editor or terminal.
        assert.match(rule[2] ?? '', /:not\([^)]*\.monaco-editor \*[^)]*\.xterm \*/);
    });

    it('never removes the focus outline without a replacement (O13)', () => {
        const hits: Hit[] = [];
        for (const file of cssFiles(RENDERER)) {
            const css = withoutComments(readFileSync(file, 'utf8'));
            for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
                const selector = match[1] ?? '';
                const body = match[2] ?? '';
                if (!/outline(-style)?:\s*(none|0)\b/.test(body)) {
                    continue;
                }
                const name = selector.trim().replace(/\s+/g, ' ');
                if (OUTLINE_ALLOWED.some((allowed) => allowed.test(name))) {
                    continue;
                }
                const line = css.slice(0, match.index + match[0].indexOf(body)).split('\n').length;
                hits.push({ file: relative(RENDERER, file), line, text: name });
            }
        }
        assert.deepEqual(hits, [], report(hits));
    });
});

/** Text roles drawn straight on the workbench surfaces. */
const TEXT_TOKENS = ['--fg', '--muted', '--accent', '--ok', '--crit', '--warn', '--symbol'];
/** Every surface those roles land on: frames, editor, raised cards, menus and toasts, code wells, hovered and selected rows. */
const SURFACES = ['--chrome', '--panel', '--editor', '--raised', '--overlay', '--inset', '--hover', '--active'];
/** Filled controls: their own foreground on their own fill. */
const FILLED_PAIRS: Array<[string, string]> = [
    ['--on-accent', '--button-bg'],
    ['--on-accent', '--button-hover'],
    ['--on-warn', '--warn'],
    ['--status-fg', '--status'],
    ['--status-fg', '--status-debug'],
];

/**
 * Rules that may drop the outline because the element signals focus some other
 * way, which the comment names.
 */
const OUTLINE_ALLOWED: RegExp[] = [
    // Text inputs that already carry an accent border (focus is the caret plus that border).
    /^\.tree-input$/, /^\.tab-rename$/, /^\.quick-input-field$/,
    /^\.terminal-find-input:focus$/, /^\.keybinding-recorder:focus$/,
    // Fields inside a wrapper that turns its border accent on :focus-within.
    /^\.af-input:focus$/, /^\.af-option \.af-select:focus$/,
];

/** The colour tokens of each theme: the dark `:root` block, overlaid by the light media query. */
function themeTokens(): Record<'dark' | 'light', Record<string, string>> {
    const css = withoutComments(readFileSync(join(RENDERER, 'styles.css'), 'utf8'));
    const blocks = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((match) => match[1] ?? '');
    const lightAt = css.indexOf('@media (prefers-color-scheme: light)');
    const lightBlock = [...css.slice(lightAt).matchAll(/:root\s*\{([^}]*)\}/g)][0]?.[1];
    assert.ok(blocks.length >= 2 && lightBlock, 'both theme blocks are found');
    const parse = (block: string): Record<string, string> => Object.fromEntries(
        [...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((match) => [match[1] ?? '', (match[2] ?? '').toLowerCase()]),
    );
    const dark = parse(blocks[0] ?? '');
    return { dark, light: { ...dark, ...parse(lightBlock ?? '') } };
}

function luminance(hex: string): number {
    const channel = (offset: number): number => {
        const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
    const hi = Math.max(luminance(a), luminance(b));
    const lo = Math.min(luminance(a), luminance(b));
    return (hi + 0.05) / (lo + 0.05);
}
