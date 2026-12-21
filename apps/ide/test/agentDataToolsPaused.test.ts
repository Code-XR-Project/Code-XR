import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ToolCatalog } from '../src/main/agents/tools/toolCatalog.ts';
import { ANALYSIS_TOOLS } from '../src/main/agents/tools/analysisTools.ts';
import { agentDataToolsPaused } from '@codexr/core/agent-context/agentDataTools';

// #1120: while the agents' data tools are paused, the IDE's built-in agent gets no analysis tools
// (and agentSessionsRuntime gives the chats no Code-XR MCP server, by the same switch).
describe('agents\' data tools paused (#1120)', () => {
    it('the switch is on', () => {
        assert.equal(agentDataToolsPaused({}), true);
    });

    it('the standard catalogue offers the built-in agent no analysis tool', () => {
        const offered = new Set(ToolCatalog.standard(null).list().map((tool) => tool.name));
        assert.ok(ANALYSIS_TOOLS.length > 0);
        for (const tool of ANALYSIS_TOOLS) {
            assert.equal(offered.has(tool.name), false, tool.name);
        }
    });
});
