// The shared set-up of the Agent Flow scenarios: the 6-dic live demo replayed
// as an IDE chat on a fresh demo lab, and the scene opened on its dataset.
// Built once per run (context.shared) and reused by every scenario that asks.
import path from 'node:path';
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { replayIdeChat, saveDataset } from '../../lib/agentFlowReplay.mjs';
import { SceneDriver } from '../../lib/scenePage.mjs';
import { demoPromptSession } from '../../fixtures/sessions/demoPromptSession.mjs';

export function demoSession(context) {
    return context.shared('agent-flow:demo-prompt', async () => {
        const project = new DemoProject(scratchDir('demo-prompt'));
        const fixture = demoPromptSession(project);
        const replay = await replayIdeChat(project, fixture.entries);
        const datasetFile = saveDataset(replay.dataset, path.join(context.out, '_data', 'demo-prompt-dataset.json'));
        const scene = await SceneDriver.open({ datasetFile, toolIds: replay.toolIds, sessionLabel: 'Live demo (prompt-agente.txt)' });
        return {
            project, fixture, replay, scene, dataset: replay.dataset,
            async close() { await scene.close(); replay.service.dispose(); replay.feed.dispose(); },
        };
    });
}
