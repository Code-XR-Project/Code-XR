import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    ANALYSIS_KIND_INFO, ANALYSIS_KINDS, applicableKinds, isAnalysisKind, isDomFile, isMetricFile, kindAppliesTo, orchestratorArgs, type AnalysisKind,
} from '../src/shared/analysisKinds.ts';
import { analysisMenuItems, paletteTarget, parentPath, pathForKind } from '../src/renderer/analysisMenu.ts';
import { menuKeyAction, menuPosition, submenuPosition } from '../src/renderer/contextMenuModel.ts';
import { resolveAnalysisTarget } from '../src/main/analysis/analysisTarget.ts';
import { finishedAnalysesOf, type SessionSummary } from '../src/main/analysis/finishedAnalyses.ts';
import { workbenchCommands, type WorkbenchCommandTargets } from '../src/renderer/commands/workbenchCommands.ts';
import type { ContextMenuItem } from '../src/renderer/contextMenuModel.ts';

const ids = (subject: Parameters<typeof applicableKinds>[0]): AnalysisKind[] => applicableKinds(subject).map((kind) => kind.id);
const PROJECT: AnalysisKind[] = ['project-livepanel', 'project-livepanel-deep', 'project-xr', 'project-xr-deep'];

describe('the analysis catalogue (#398)', () => {
    it('has the extension\'s eleven kinds, each with its own command', () => {
        assert.equal(ANALYSIS_KINDS.length, 11);
        assert.equal(new Set(ANALYSIS_KINDS.map((kind) => ANALYSIS_KIND_INFO[kind].commandId)).size, 11);
        assert.equal(new Set(ANALYSIS_KINDS.map((kind) => ANALYSIS_KIND_INFO[kind].label)).size, 11);
        for (const kind of ANALYSIS_KINDS) {
            assert.equal(ANALYSIS_KIND_INFO[kind].id, kind);
        }
        assert.equal(ANALYSIS_KIND_INFO['project-xr-deep'].label, 'Analyse Project (XR Deep)');
        assert.equal(ANALYSIS_KIND_INFO['directory-livepanel'].label, 'Analyse Folder (LivePanel)');
        assert.equal(ANALYSIS_KIND_INFO['dom'].label, 'Visualize DOM');
        assert.ok(isAnalysisKind('file-xr'));
        for (const old of ['xr-deep', 'livepanel-deep', 'xr-file', 'livepanel-file', 42, null]) {
            assert.equal(isAnalysisKind(old), false, String(old));
        }
    });

    it('knows the files a file analysis or the DOM applies to, from the core\'s languages', () => {
        for (const file of ['a.py', 'src/b.TS', 'c.rs', 'd.vue', 'e.ttcn3', 'f.cc', 'g.ps1']) {
            assert.ok(isMetricFile(file), file);
        }
        for (const file of ['README.md', 'index.html', 'Makefile', '.py', 'a.json', 'dir.py/readme']) {
            assert.equal(isMetricFile(file), false, file);
        }
        for (const file of ['index.html', 'a/b.HTM', 'c.xhtml']) {
            assert.ok(isDomFile(file), file);
        }
        assert.equal(isDomFile('a.ts'), false);
    });

    it('offers the kinds the extension\'s menus offer on each subject', () => {
        assert.deepEqual(ids({ type: 'file', path: 'src/a.ts' }), ['file-livepanel', 'file-xr', ...PROJECT]);
        assert.deepEqual(ids({ type: 'file', path: 'web/index.html' }), [...PROJECT, 'dom']);
        assert.deepEqual(ids({ type: 'file', path: 'notes.md' }), PROJECT);
        assert.deepEqual(ids({ type: 'directory', path: 'src' }), ['directory-livepanel', 'directory-livepanel-deep', 'directory-xr', 'directory-xr-deep', ...PROJECT]);
        assert.deepEqual(ids({ type: 'project' }), PROJECT);
        assert.equal(kindAppliesTo('directory-xr', { type: 'file', path: 'a.ts' }), false);
        assert.equal(kindAppliesTo('dom', { type: 'directory', path: 'web' }), false);
    });

    it('maps every kind to its orchestrateAnalysis call', () => {
        const expected: Record<AnalysisKind, [string, string, boolean]> = {
            'file-livepanel': ['LivePanel', 'file', false],
            'file-xr': ['XR', 'file', false],
            'directory-livepanel': ['LivePanel', 'directory', false],
            'directory-livepanel-deep': ['LivePanel', 'directory', true],
            'directory-xr': ['XR', 'directory', false],
            'directory-xr-deep': ['XR', 'directory', true],
            'project-livepanel': ['LivePanel', 'directory', false],
            'project-livepanel-deep': ['LivePanel', 'directory', true],
            'project-xr': ['XR', 'directory', false],
            'project-xr-deep': ['XR', 'directory', true],
            'dom': ['VisualizeDOM', 'file', false],
        };
        for (const kind of ANALYSIS_KINDS) {
            const args = orchestratorArgs(kind, '/w/x');
            assert.deepEqual([args.mode, args.targetType, args.deep], expected[kind], kind);
            assert.equal(args.targetPath, '/w/x');
        }
    });
});

describe('the analysis menus (#398)', () => {
    const labels = (items: readonly ContextMenuItem[]): string[] => items.map((item) => ('separator' in item ? '---' : item.label));
    const submenuOf = (items: readonly ContextMenuItem[]): readonly ContextMenuItem[] => {
        const entry = items.find((item) => 'submenu' in item);
        assert.ok(entry && 'submenu' in entry);
        return entry.submenu;
    };

    it('puts the applicable kinds in a submenu, grouped by target, and runs them on the right path', () => {
        const runs: [AnalysisKind, string][] = [];
        const items = analysisMenuItems({ type: 'directory', path: 'src/lib' }, { enabled: true, lastKind: 'file-xr', run: (kind, at) => runs.push([kind, at]), testPrefix: 'x' });
        assert.deepEqual(labels(items), ['Code-XR: Analysis'], 'the last kind (a file kind) does not apply to a folder');
        const submenu = submenuOf(items);
        assert.deepEqual(labels(submenu), [
            'Analyse Folder (LivePanel)', 'Analyse Folder (LivePanel Deep)', 'Analyse Folder (XR)', 'Analyse Folder (XR Deep)', '---',
            'Analyse Project (LivePanel)', 'Analyse Project (LivePanel Deep)', 'Analyse Project (XR)', 'Analyse Project (XR Deep)',
        ]);
        for (const item of submenu) {
            if ('run' in item) { item.run(); }
        }
        assert.deepEqual(runs[2], ['directory-xr', 'src/lib']);
        assert.deepEqual(runs[7], ['project-xr-deep', ''], 'a project kind runs on the open folder');
    });

    it('shows Run Last when the last kind applies, and disables everything while an analysis cannot start', () => {
        const runs: [AnalysisKind, string][] = [];
        const items = analysisMenuItems({ type: 'file', path: 'web/index.html' }, { enabled: false, lastKind: 'dom', run: (kind, at) => runs.push([kind, at]), testPrefix: 'tab-menu' });
        assert.deepEqual(labels(items), ['Run Last: Visualize DOM', 'Code-XR: Analysis']);
        const runLast = items[0];
        assert.ok(runLast && 'run' in runLast);
        assert.equal(runLast.enabled, false);
        assert.equal(runLast.testId, 'tab-menu-analysis-run-last');
        runLast.run();
        assert.deepEqual(runs, [['dom', 'web/index.html']]);
        assert.deepEqual(labels(submenuOf(items)).slice(-2), ['---', 'Visualize DOM']);
        assert.ok(submenuOf(items).every((item) => 'separator' in item || item.enabled === false));
        assert.deepEqual(labels(analysisMenuItems({ type: 'project' }, { enabled: true, lastKind: 'project-xr-deep', run: () => undefined, testPrefix: 'x' })),
            ['Run Last: Analyse Project (XR Deep)', 'Code-XR: Analysis']);
    });

    it('resolves the palette\'s target from the active file', () => {
        assert.equal(paletteTarget('project-xr', null), '');
        assert.equal(paletteTarget('file-xr', null), null);
        assert.equal(paletteTarget('file-xr', 'src/a.ts'), 'src/a.ts');
        assert.equal(paletteTarget('file-xr', 'README.md'), null);
        assert.equal(paletteTarget('dom', 'web/index.html'), 'web/index.html');
        assert.equal(paletteTarget('directory-xr-deep', 'src/a.ts'), 'src');
        assert.equal(paletteTarget('directory-xr-deep', 'a.ts'), '', 'a file at the top: its folder is the open folder');
        assert.equal(paletteTarget('directory-xr', null), null);
        assert.equal(parentPath('a/b/c.ts'), 'a/b');
        assert.equal(pathForKind('project-xr', { type: 'file', path: 'a.ts' }), '');
    });

    it('gives the palette one command per kind', () => {
        const started: AnalysisKind[] = [];
        const targets = new Proxy({}, {
            get: (_target, name) => (name === 'analyse' ? (kind: AnalysisKind) => started.push(kind) : () => true),
        }) as WorkbenchCommandTargets;
        const commands = workbenchCommands(targets).filter((command) => command.category === 'Code-XR' && command.title.match(/^(Analyse|Visualize)/));
        assert.deepEqual(commands.map((command) => command.id).sort(), ANALYSIS_KINDS.map((kind) => ANALYSIS_KIND_INFO[kind].commandId).sort());
        commands.find((command) => command.id === 'codexr.analyseFolderXrDeep')?.run();
        assert.deepEqual(started, ['directory-xr-deep']);
    });
});

describe('the context menu\'s submenus (#398)', () => {
    const viewport = { width: 1000, height: 600, rightInset: 0 };
    const size = { width: 200, height: 150 };

    it('keeps a menu inside the window and left of the scene view', () => {
        assert.deepEqual(menuPosition(100, 100, size, viewport), { left: 100, top: 100 });
        assert.deepEqual(menuPosition(950, 580, size, viewport), { left: 796, top: 446 });
        assert.deepEqual(menuPosition(500, 100, size, { ...viewport, rightInset: 400 }), { left: 396, top: 100 });
        assert.deepEqual(menuPosition(-20, -5, size, viewport), { left: 4, top: 4 });
    });

    it('opens a submenu to the right of its menu, or to the left when it would not fit', () => {
        assert.deepEqual(submenuPosition({ left: 100, right: 320, top: 200 }, size, viewport), { left: 318, top: 196 });
        assert.deepEqual(submenuPosition({ left: 600, right: 820, top: 200 }, size, viewport), { left: 402, top: 196 });
        // Left of the scene view: the same flip happens against its edge.
        assert.deepEqual(submenuPosition({ left: 300, right: 520, top: 200 }, size, { ...viewport, rightInset: 300 }), { left: 102, top: 196 });
        // Near the bottom it moves up; a menu at the very left flips no further than the margin.
        assert.deepEqual(submenuPosition({ left: 100, right: 320, top: 560 }, size, viewport), { left: 318, top: 446 });
        assert.deepEqual(submenuPosition({ left: 0, right: 900, top: 10 }, size, viewport).left, 4);
    });

    it('maps keys to moves, opening and closing', () => {
        assert.equal(menuKeyAction('ArrowDown', false, false), 'next');
        assert.equal(menuKeyAction('ArrowUp', true, false), 'previous');
        assert.equal(menuKeyAction('Home', false, false), 'first');
        assert.equal(menuKeyAction('End', false, false), 'last');
        assert.equal(menuKeyAction('ArrowRight', false, true), 'open');
        assert.equal(menuKeyAction('Enter', false, true), 'open');
        assert.equal(menuKeyAction(' ', false, true), 'open');
        assert.equal(menuKeyAction('ArrowRight', false, false), null);
        assert.equal(menuKeyAction('Enter', false, false), null, 'Enter on a plain item clicks it');
        assert.equal(menuKeyAction('ArrowLeft', true, false), 'close');
        assert.equal(menuKeyAction('ArrowLeft', false, false), null);
        assert.equal(menuKeyAction('Escape', true, false), 'close');
        assert.equal(menuKeyAction('Escape', false, false), 'close-all');
        assert.equal(menuKeyAction('Tab', true, false), 'close-all');
        assert.equal(menuKeyAction('a', false, false), null);
    });
});

describe('the main process\'s check of an analysis target (#398)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-target-'));
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), '');
    fs.writeFileSync(path.join(root, 'index.html'), '');
    fs.writeFileSync(path.join(root, 'notes.md'), '');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-outside-'));
    let linked = true;
    try {
        fs.symlinkSync(outside, path.join(root, 'out-link'), 'junction');
    } catch {
        linked = false; // No symlinks for this user (Windows without developer mode).
    }

    it('accepts a target of the right type inside the folder', async () => {
        assert.deepEqual(await resolveAnalysisTarget(root, 'project-xr', ''), { ok: true, absolute: root });
        assert.deepEqual(await resolveAnalysisTarget(root, 'directory-xr-deep', 'src'), { ok: true, absolute: path.join(root, 'src') });
        assert.deepEqual(await resolveAnalysisTarget(root, 'directory-livepanel', ''), { ok: true, absolute: root });
        assert.deepEqual(await resolveAnalysisTarget(root, 'file-xr', 'src/a.ts'), { ok: true, absolute: path.join(root, 'src', 'a.ts') });
        assert.deepEqual(await resolveAnalysisTarget(root, 'dom', 'index.html'), { ok: true, absolute: path.join(root, 'index.html') });
    });

    it('refuses a target that is missing, of the wrong type, or not analysable', async () => {
        for (const [kind, target] of [['file-xr', 'src'], ['directory-xr', 'src/a.ts'], ['file-xr', 'notes.md'], ['dom', 'src/a.ts'], ['file-xr', 'gone.ts']] as const) {
            const result = await resolveAnalysisTarget(root, kind, target);
            assert.equal(result.ok, false, `${kind} on ${target}`);
        }
    });

    it('refuses a path outside the folder, by name or through a link', async () => {
        await assert.rejects(resolveAnalysisTarget(root, 'directory-xr', '../x'));
        await assert.rejects(resolveAnalysisTarget(root, 'file-xr', '/etc/passwd'));
        await assert.rejects(resolveAnalysisTarget(root, 'project-xr', 'src'), /open folder itself/);
        await assert.rejects(resolveAnalysisTarget(root, 'file-xr', 42));
        if (linked) {
            const result = await resolveAnalysisTarget(root, 'directory-xr', 'out-link');
            assert.equal(result.ok, false);
        }
    });
});

describe('Run again closes the finished analysis it repeats (#576)', () => {
    const project = '/work/demo-lab';
    const args = orchestratorArgs('project-xr', project);
    const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
        id, targetPath: project, analysisMode: args.mode, targetType: args.targetType, isDeep: args.deep, status: 'monitoring', ...over,
    });

    it('finds the finished session the core would refuse a new run for', () => {
        assert.deepEqual(finishedAnalysesOf([session('a'), session('b', { targetPath: `${project}/` })], args, 'linux'), ['a', 'b']);
        assert.deepEqual(finishedAnalysesOf([session('c', { targetPath: 'C:\\Work\\Demo' })], orchestratorArgs('project-xr', 'c:\\work\\demo'), 'win32'), ['c']);
    });

    it('leaves other targets, kinds, depths, running and closed sessions alone', () => {
        assert.deepEqual(finishedAnalysesOf([
            session('other-target', { targetPath: '/work/other' }),
            session('other-mode', { analysisMode: 'LivePanel' }),
            session('other-type', { targetType: 'file' }),
            session('other-depth', { isDeep: !args.deep }),
            session('in-progress', { status: 'analyzing' }),
            session('creating', { status: 'creating' }),
            session('closed', { status: 'closed' }),
            session('error', { status: 'error' }),
        ], args, 'linux'), []);
    });
});
