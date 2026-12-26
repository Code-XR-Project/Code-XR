import { shell, type WebContents } from '../host/desktop.ts';
import { getHost } from '@codexr/core/host/hostRegistry';
import { isAnalysisKind } from '../../shared/analysisKinds.ts';
import { AUTO_START_MODES, IPC_CHANNELS, IPC_EVENTS, SCENE_ADDRESSES, type AnalysisStartResult, type AutoStartMode, type SceneAddress } from '../../shared/api.ts';
import { toAskFileRequest } from '../../shared/askFile.ts';
import { toBriefingTheme } from '../../shared/briefing.ts';
import { getLocale, t } from '../../shared/i18n/i18n.ts';
import { toRevealOptions } from '../../shared/riskLens.ts';
import { toSceneHighlightRequest } from '../../shared/sceneHighlight.ts';
import type { CoreServices } from '../core/coreRuntime.ts';
import type { ExperimentHost } from '../experiment/experimentHost.ts';
import { ownerOf, type IpcHandle } from '../ipcHandle.ts';
import { currentWorkspaceInfo, workspaceOf } from '../workspace/workspaceWindows.ts';
import type { AnalysisService } from './analysisService.ts';
import { askFile } from './askFileService.ts';
import { BriefingPages } from './briefingService.ts';
import { RiskLensService } from './riskLensService.ts';
import { registerSceneMessages } from './sceneMessages.ts';
import { sanitizeBounds } from './sceneUrl.ts';
import { setSceneBounds } from './sceneView.ts';

/**
 * The analyses and the scene view beside the code (#16). Every call acts on
 * the calling window's own analysis and scene; a path is resolved inside the
 * folder that window has open.
 */
export function registerAnalysisHandlers(handle: IpcHandle, core: CoreServices, experiment: ExperimentHost): void {
    registerSceneMessages(core.analysis);
    /** A Code-XR view the person asked for, refused while the study's condition turns them off (logged as a violation). */
    const assertSceneAllowed = (): void => {
        if (!experiment.sceneAllowed()) {
            experiment.record('condition.violation', { feature: 'scene' });
            throw new Error(t('experiment.sceneOff'));
        }
    };
    handle(IPC_CHANNELS.analysisAnalyse, (event, kind, target, options) => {
        const win = ownerOf(event);
        if (!isAnalysisKind(kind)) {
            throw new Error(`Unknown analysis kind: ${String(kind)}`);
        }
        const auto = typeof options === 'object' && options !== null && (options as { auto?: unknown }).auto === true;
        // #1027: an automatic start is skipped quietly in a condition without the views; one asked for is refused.
        if (auto && !experiment.sceneAllowed()) {
            return { ok: false, reason: 'skipped', message: 'The study condition has the Code-XR views off.' } satisfies AnalysisStartResult;
        }
        if (!auto) {
            assertSceneAllowed();
            experiment.record('scene.opened', { analysis: kind });
        }
        return core.analysis.analyse(win, currentWorkspaceInfo(event.sender)?.root, kind, target, { auto });
    });
    handle(IPC_CHANNELS.analysisGetAutoStart, () => core.analysis.autoStart());
    handle(IPC_CHANNELS.analysisSetAutoStart, (_event, mode) => {
        if (!(AUTO_START_MODES as readonly unknown[]).includes(mode)) {
            throw new Error(`Unknown auto-start mode: ${String(mode)}`);
        }
        return core.analysis.setAutoStart(mode as AutoStartMode);
    });
    handle(IPC_CHANNELS.analysisSetSceneNoteMarkers, (event, paths) => core.analysis.setSceneNoteMarkers(ownerOf(event), currentWorkspaceInfo(event.sender)?.root, paths));
    handle(IPC_CHANNELS.analysisSetSceneBounds, (event, bounds) => setSceneBounds(ownerOf(event), sanitizeBounds(bounds)));
    handle(IPC_CHANNELS.analysisCloseScene, (event) => core.analysis.closeScene(ownerOf(event)));
    // #155: sharing acts on the calling window's scene only; no server id or URL comes from the page.
    handle(IPC_CHANNELS.analysisShareScene, (event) => core.analysis.shareScene(ownerOf(event)));
    handle(IPC_CHANNELS.analysisStopSharingScene, (event) => core.analysis.stopSharingScene(ownerOf(event)));
    handle(IPC_CHANNELS.analysisCopySceneAddress, (event, which) => {
        if (!(SCENE_ADDRESSES as readonly unknown[]).includes(which)) {
            throw new Error(`Unknown scene address: ${String(which)}`);
        }
        core.analysis.copySceneAddress(ownerOf(event), which as SceneAddress);
    });
    // #178: a workspace path only, resolved inside the calling window's folder.
    // #635: the IDE's scene pane is a desktop view, so every reveal from the IDE (the editor, the risk
    // lens, the Project Briefing) also flies its camera to the file; a headset keeps the mark alone.
    handle(IPC_CHANNELS.analysisRevealInScene, (event, path, options) => {
        const reveal = toRevealOptions(options);
        // #1013: a team action names no file (the window's scene is asked whatever it shows).
        const target = reveal.team ? '' : workspaceOf(event.sender).displayPath(path, 'absolute');
        return core.analysis.revealInScene(event.sender, target, { ...reveal, fly: true });
    });
    // #641: the risk lens (#637), read from the calling window's analysis; its folder watcher says when to ask again.
    const riskPages = analysisPages(core.analysis, (id) => riskLens.forget(id));
    const riskLens = new RiskLensService({
        analysisDir: riskPages.analysisDir,
        workspaceRoot: riskPages.workspaceRoot,
        notify: (id) => riskPages.get(id)?.send(IPC_EVENTS.analysisRiskChanged),
    });
    handle(IPC_CHANNELS.analysisRiskOf, (event, path) => {
        const contents = event.sender;
        riskPages.remember(contents);
        return riskLens.riskOf(contents.id, workspaceOf(contents).displayPath(path, 'absolute'));
    });
    // #1005: "Ask This File" ("talk to the buildings", epic #994): the same analysis as the risk lens,
    // the shared core's answer, the IDE's AI only when the tab's "Use my AI" is on.
    handle(IPC_CHANNELS.analysisAskFile, async (event, path, request) => {
        const checked = toAskFileRequest(request);
        if (typeof path !== 'string' || !checked) {
            throw new Error('Ask This File needs a path and a question');
        }
        const contents = event.sender;
        riskPages.remember(contents);
        const absolutePath = workspaceOf(contents).displayPath(path, 'absolute');
        const location = await riskLens.fileOf(contents.id, absolutePath);
        const host = getHost();
        // The window's per-function metrics when they cover the file, else one run of the backend on it.
        const functions = location
            ? async () => {
                const file = await core.metrics.fileFunctions(contents, location.folder, location.relativePath, absolutePath);
                return file ? { files: [file] } : null;
            }
            : undefined;
        return askFile(location, checked, host.interpretWithAi?.bind(host), functions);
    });
    // #646: the Project Briefing of the calling window's analysis.
    const briefingSenders = analysisPages(core.analysis, (id) => briefingPages.forget(id));
    const briefingPages = new BriefingPages({
        analysisDir: briefingSenders.analysisDir,
        workspaceRoot: briefingSenders.workspaceRoot,
        // The page, its title and its messages follow the IDE's display language.
        locale: () => getLocale(),
    });
    handle(IPC_CHANNELS.analysisProjectBriefing, (event, theme) => {
        const contents = event.sender;
        briefingSenders.remember(contents);
        return briefingPages.page(contents.id, toBriefingTheme(theme));
    });
    // The page's actions are checked here, against the briefing this window shows.
    handle(IPC_CHANNELS.analysisBriefingAction, (event, message) => briefingPages.action(event.sender.id, message));
    // #541: an agent turn's files, each a workspace path resolved inside the calling window's folder.
    handle(IPC_CHANNELS.analysisHighlightInScene, (event, request) => {
        const checked = toSceneHighlightRequest(request);
        if (!checked) {
            throw new Error('Nothing to show in the scene.');
        }
        const workspace = workspaceOf(event.sender);
        const files = checked.files.flatMap((file) => {
            try {
                return [{ absolutePath: workspace.displayPath(file.path, 'absolute'), ...(file.functions ? { functions: file.functions } : {}) }];
            } catch {
                return [];
            }
        });
        return core.analysis.highlightInScene(event.sender, files);
    });
    handle(IPC_CHANNELS.analysisClearSceneHighlight, (event) => core.analysis.clearSceneHighlight(event.sender));
    // #339: the same, for a file or a folder: the scene drills into it.
    handle(IPC_CHANNELS.analysisAnalyzeInScene, (event, path) => {
        assertSceneAllowed();
        return core.analysis.analyzeInScene(event.sender, workspaceOf(event.sender).displayPath(path, 'absolute'));
    });
    // #19: XR acts on the calling window's scene only, like sharing.
    handle(IPC_CHANNELS.analysisEnterXr, (event) => {
        assertSceneAllowed();
        experiment.record('xr.entered');
        return core.analysis.enterXr(ownerOf(event));
    });
    handle(IPC_CHANNELS.analysisOpenSceneInBrowser, (event) => core.analysis.openSceneInBrowser(ownerOf(event), (url) => shell.openExternal(url)));
    handle(IPC_CHANNELS.analysisHeadsetLink, (event) => core.analysis.headsetLink(ownerOf(event)));
    // O10 (#512): the scene placeholder's Reload and Run again act on the calling window's scene only.
    handle(IPC_CHANNELS.analysisReloadScene, (event) => core.analysis.reloadScene(ownerOf(event)));
    handle(IPC_CHANNELS.analysisRerunScene, (event) => core.analysis.rerunScene(ownerOf(event), currentWorkspaceInfo(event.sender)?.root));
    handle(IPC_CHANNELS.analysisSetFollowsChanges, (_event, enabled) => {
        if (typeof enabled !== 'boolean') {
            throw new Error('Following changes is on or off.');
        }
        return core.analysis.setFollowsChanges(enabled);
    });
}

/** The pages a per-page service has answered, by id, so that it can find a page's analysis later; `onGone` when one closes. */
function analysisPages(analysis: AnalysisService, onGone: (id: number) => void) {
    const pages = new Map<number, WebContents>();
    const get = (id: number): WebContents | null => {
        const contents = pages.get(id);
        return contents && !contents.isDestroyed() ? contents : null;
    };
    return {
        get,
        remember(contents: WebContents): void {
            const { id } = contents;
            if (!pages.has(id)) {
                pages.set(id, contents);
                contents.once('destroyed', () => {
                    onGone(id);
                    pages.delete(id);
                });
            }
        },
        analysisDir(id: number): string | null {
            const contents = get(id);
            return contents ? analysis.outputDirectory(contents) : null;
        },
        workspaceRoot(id: number): string | null {
            const contents = get(id);
            return contents ? currentWorkspaceInfo(contents)?.root ?? null : null;
        },
    };
}
