// Replays an agent session through the code the hosts ship and returns the
// Agent Flow dataset the XR scene would draw:
//
//   ACP session/update ─▶ IDE acpMapping.mapSessionUpdate ─▶ IDE AgentFlowFeed
//     ─▶ core AcpSessionEventMapper ─▶ live trace source ─▶ core AgentFlowService
//     ─▶ buildAgentFlowDataset (city from the real backend analysis, floors from
//        the backend's functions mode, re-analysed after the agent's changes)
//
// Needs the TypeScript loader (run.mjs starts Node with it), because the IDE
// and core modules are imported from their sources, as the IDE's tests do.
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './project.mjs';

const ide = (rel) => import(path.join(REPO_ROOT, 'apps', 'ide', 'src', rel));

async function modules() {
    const [feedModule, mappingModule, serviceModule, metricsModule, sourcesModule, transcriptModule] = await Promise.all([
        ide('main/agentSessions/agentFlowFeed.ts'),
        ide('main/agentSessions/acpMapping.ts'),
        import('@codexr/core/agent-flow/agentFlowService'),
        import('@codexr/core/metrics/functionMetrics'),
        import('@codexr/core/agent-flow/agentTraceSources'),
        import('@codexr/core/agent-flow/claudeCodeTranscript'),
    ]);
    return { ...feedModule, ...mappingModule, ...serviceModule, ...metricsModule, ...sourcesModule, ...transcriptModule };
}

/**
 * The floors' functions as core/server/analysis/agentFlowHostWiring.ts
 * `toFloorFunctions` builds them (that module cannot load under type
 * stripping; keep the two in step).
 */
function toFloorFunctions(parseFunctionMetrics, payload) {
    const readable = Array.isArray(payload)
        ? payload.filter((entry) => !(entry && typeof entry === 'object' && entry.status === 'error'))
        : payload;
    return parseFunctionMetrics(readable).map((file) => ({
        path: file.path,
        functions: file.functions.map((fn) => ({ name: fn.name, lineStart: fn.lineStart, lineEnd: fn.lineEnd })),
    }));
}

/**
 * @param {import('./project.mjs').DemoProject} project
 * @param {object[]} entries from a session fixture ({ acp } | { event } | { disk })
 * @param {{ chatId?: string, title?: string, start?: number, stepMs?: number, discovery?: object, hiddenFile?: string, mcpServers?: string[] }} options
 *   mcpServers: what the IDE seeds every chat with (the real IDE: ['code-xr'], AF10/#601)
 */
export async function replayIdeChat(project, entries, options = {}) {
    const m = await modules();
    const start = options.start ?? Date.parse('2026-12-06T15:00:00Z');
    const stepMs = options.stepMs ?? 1500;
    let clock = start;
    const now = () => clock;
    project.analyse();
    const service = new m.AgentFlowService({
        root: project.root,
        staticRoot: project.staticRoot,
        discovery: options.discovery ?? { home: path.join(project.base, 'home') },
        throttleMs: 5,
        now,
        functions: async (paths) => toFloorFunctions(m.parseFunctionMetrics, project.functions(paths)),
    });
    const feed = new m.AgentFlowFeed(now, {
        ...(options.hiddenFile ? { hiddenFile: options.hiddenFile } : {}),
        ...(options.mcpServers ? { mcpServers: () => options.mcpServers } : {}),
    });
    const chatId = options.chatId ?? '0f8c1f3e-5b8a-4c39-9a51-acce97a2c001';
    const state = {
        id: chatId, agentId: 'claude-code', agentName: 'Claude Code', title: options.title ?? 'Live demo',
        status: 'running', items: [], createdAt: new Date(start).toISOString(), agentSessionId: null,
    };
    const info = { state, root: project.root, workRoot: project.root };
    // The first event of a chat seeds its source from the (empty) transcript.
    feed.onEvent(info, { type: 'status', status: 'running' });
    const sourceId = m.agentFlowSourceId(chatId);
    const listed = service.listSources().find((source) => source.id === sourceId);
    if (!listed) { throw new Error(`the chat ${sourceId} is not in the scene's session list`); }
    service.open(sourceId);
    const ctx = { newId: (() => { let n = 0; return () => `n${++n}`; })() };
    for (const entry of entries) {
        clock += stepMs;
        if (entry.acp) {
            for (const event of m.mapSessionUpdate(entry.acp, ctx)) { feed.onEvent(info, event); }
        } else if (entry.event) {
            const at = new Date(clock).toISOString();
            feed.onEvent(info, { ...entry.event, ...(entry.event.type === 'user' || entry.event.type === 'turn-end' ? { at } : {}) });
        } else if (entry.disk) {
            applyDisk(project, entry.disk);
        }
    }
    // The live re-analysis after the agent saved its files, then the dataset.
    project.analyse();
    service.requestRefresh();
    await service.functionsSettled();
    const dataset = service.rebuildNow();
    if (!dataset) { throw new Error(`Agent Flow could not build the dataset: ${service.getEntity().message ?? 'unknown error'}`); }
    // Steps carry no tool id: one step per tool call, in call order, lets scenarios name steps by tool id.
    const toolIds = entries.filter((entry) => entry.acp?.sessionUpdate === 'tool_call').map((entry) => entry.acp.toolCallId);
    if (toolIds.length !== dataset.steps.length) {
        throw new Error(`${toolIds.length} tool calls became ${dataset.steps.length} steps: name steps by seq instead of tool id`);
    }
    return { dataset, toolIds, service, feed, info, sourceId, modules: m };
}

function applyDisk(project, disk) {
    switch (disk.op) {
        case 'write': project.write(disk.rel, disk.text); break;
        case 'edit': project.edit(disk.rel, disk.oldText, disk.newText); break;
        case 'git': project.git(...disk.args); break;
        default: throw new Error(`unknown disk op ${disk.op}`);
    }
}

/** Saves a dataset where the scene page can fetch it. */
export function saveDataset(dataset, file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(dataset));
    return file;
}
