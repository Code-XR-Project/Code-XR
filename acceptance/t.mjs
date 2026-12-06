import { DemoProject, scratchDir } from './lib/project.mjs';
import { replayIdeChat } from './lib/agentFlowReplay.mjs';
import { demoPromptSession } from './fixtures/sessions/demoPromptSession.mjs';
const p = new DemoProject(scratchDir('t'));
const { dataset } = await replayIdeChat(p, demoPromptSession(p).entries);
console.log(dataset.files.length, dataset.steps.length, dataset.actors.map(a=>a.label||a.id), dataset.warnings);
for (const s of dataset.steps) console.log(s.seq, s.actor, s.kind, s.tool, s.title?.slice(0,50), 'files', JSON.stringify(s.files), s.floors? 'floors':'' , s.created? 'C'+s.created:'', s.deleted?'D'+s.deleted:'', s.moves?'M'+JSON.stringify(s.moves):'');
