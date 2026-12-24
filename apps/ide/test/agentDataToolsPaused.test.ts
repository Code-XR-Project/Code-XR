import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ToolCatalog } from '../src/main/agents/tools/toolCatalog.ts';
import { ANALYSIS_TOOLS } from '../src/main/agents/tools/analysisTools.ts';
import { agentDataToolsPaused } from '@codexr/core/agent-context/agentDataTools';
import { setScenePreferences } from '@codexr/core/charts/scenePreferences';
import { codexrMcpServerSpec } from '../src/main/agentSessions/codexrMcpSpec.ts';

const DATA_TOOLS = ['get_agent_turns', 'get_functions', 'get_hotspots', 'get_metrics', 'get_scene_selection'];
const offered = (): Set<string> => new Set(ToolCatalog.standard(null).list().map((tool) => tool.name));

// #1120: while the agents' data tools are paused, the IDE's built-in agent gets no analysis tools
// (and agentSessionsRuntime gives the chats no Code-XR MCP server, by the same switch),
// #1215: but those of the data the person allows in Settings > AI Data, read at each call.
describe('agents\' data tools paused (#1120), but the data the person allows (#1215)', () => {
    it('the switch is on', () => {
        assert.equal(agentDataToolsPaused({}), true);
    });

    it('the standard catalogue offers the built-in agent only the data tools the settings allow', () => {
        assert.ok(ANALYSIS_TOOLS.length > DATA_TOOLS.length);
        try {
            setScenePreferences({});
            assert.deepEqual(ANALYSIS_TOOLS.map((tool) => tool.name).filter((name) => offered().has(name)).sort(), DATA_TOOLS, 'all three kinds by default');
            setScenePreferences({ agentData: { sceneSelection: true, agentTurns: false, metrics: false } });
            assert.deepEqual(ANALYSIS_TOOLS.map((tool) => tool.name).filter((name) => offered().has(name)), ['get_scene_selection']);
            const catalog = ToolCatalog.standard(null);
            setScenePreferences({ agentData: { sceneSelection: false, agentTurns: false, metrics: false } });
            assert.equal(catalog.list().some((tool) => ANALYSIS_TOOLS.some((analysis) => analysis.name === tool.name)), false, 'a running catalogue follows a change');
        } finally {
            setScenePreferences({});
        }
    });

    it('the chats\' server gets the kinds as CODEXR_AGENT_DATA', () => {
        const spec = codexrMcpServerSpec({ execPath: '/node', appPath: '/app', root: '/p', analysisDir: null, isPackaged: false, agentData: 'metrics' });
        assert.deepEqual(spec.env, [{ name: 'CODEXR_AGENT_DATA', value: 'metrics' }]);
        assert.deepEqual(codexrMcpServerSpec({ execPath: '/node', appPath: '/app', root: '/p', analysisDir: null, isPackaged: false }).env, []);
    });
});
