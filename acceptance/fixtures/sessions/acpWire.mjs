// Builders for the ACP `session/update` notifications Claude Code's ACP adapter
// sends (the wire format the Code-XR IDE receives), so session fixtures read
// like the real stream: a `tool_call` when a tool starts, a `tool_call_update`
// when it ends, Claude Code's tool name in `_meta.claudeCode`, console output
// as fenced text, Grep answers as text, diffs for Write/Edit.
//
// Each builder returns entries for replaySession(): { acp } is one update,
// { event } is a session event the IDE produces itself (the person's prompt,
// the end of a turn), { disk } changes the project like the tool did.

const meta = (toolName, parentToolUseId) => ({ claudeCode: { toolName, ...(parentToolUseId ? { parentToolUseId } : {}) } });
const text = (value) => ({ type: 'content', content: { type: 'text', text: value } });

export function user(prompt) {
    return [{ event: { type: 'user', text: prompt } }];
}

export function turnEnd(stopReason = 'end_turn') {
    return [{ event: { type: 'turn-end', stopReason } }];
}

export function plan(entries) {
    return [{ acp: { sessionUpdate: 'plan', entries: entries.map((content, i) => ({ content, priority: 'medium', status: i === 0 ? 'in_progress' : 'pending' })) } }];
}

function tool(id, { title, kind, toolName, rawInput, locations, parent }, result) {
    return [
        { acp: { sessionUpdate: 'tool_call', toolCallId: id, title, kind, status: 'pending', rawInput, ...(locations ? { locations } : {}), content: [], _meta: meta(toolName, parent) } },
        { acp: { sessionUpdate: 'tool_call_update', toolCallId: id, status: result.status ?? 'completed', ...(result.content ? { content: result.content } : {}), ...(result.locations ? { locations: result.locations } : {}), _meta: meta(toolName, parent) } },
    ];
}

/** Bash: the command line in the title, its console output fenced as text. */
export function bash(id, command, output, { exitCode = 0, parent, disk } = {}) {
    const fenced = `\`\`\`console\n${output}\n\`\`\``;
    return [
        ...tool(id, { title: `\`${command}\``, kind: 'execute', toolName: 'Bash', rawInput: { command, description: command }, parent },
            { status: exitCode === 0 ? 'completed' : 'failed', content: [text(fenced)] }),
        ...(disk ? [{ disk }] : []),
    ];
}

/** Grep (files_with_matches): no locations, a text answer. */
export function grep(id, pattern, files, { parent } = {}) {
    const answer = files.length ? `Found ${files.length} file${files.length === 1 ? '' : 's'}\n${files.join('\n')}` : 'No files found';
    return tool(id, { title: `grep "${pattern}"`, kind: 'search', toolName: 'Grep', rawInput: { pattern, output_mode: 'files_with_matches' }, parent },
        { content: [text(answer)] });
}

export function glob(id, pattern, files, { parent } = {}) {
    return tool(id, { title: `Find \`${pattern}\``, kind: 'search', toolName: 'Glob', rawInput: { pattern }, parent },
        { content: [text(files.join('\n'))] });
}

export function read(id, absPath, content, { parent } = {}) {
    return tool(id, { title: `Read ${absPath}`, kind: 'read', toolName: 'Read', rawInput: { file_path: absPath }, locations: [{ path: absPath, line: 0 }], parent },
        { content: [text(`\`\`\`\n${content}\n\`\`\``)] });
}

export function write(id, absPath, rel, newText, { parent } = {}) {
    return [
        ...tool(id, { title: `Write ${absPath}`, kind: 'edit', toolName: 'Write', rawInput: { file_path: absPath, content: newText }, locations: [{ path: absPath }], parent },
            { content: [{ type: 'diff', path: absPath, oldText: null, newText }] }),
        { disk: { op: 'write', rel, text: newText } },
    ];
}

/** Edit: the adapter sends the replaced snippet as the diff and the line it starts at. */
export function edit(id, absPath, rel, oldText, newText, line, { parent } = {}) {
    return [
        ...tool(id, { title: `Edit \`${absPath}\``, kind: 'edit', toolName: 'Edit', rawInput: { file_path: absPath, old_string: oldText, new_string: newText }, locations: [{ path: absPath, line }], parent },
            { content: [{ type: 'diff', path: absPath, oldText, newText }], locations: [{ path: absPath, line }] }),
        { disk: { op: 'edit', rel, oldText, newText } },
    ];
}

/** Agent (Task): kind think, the sub-agent's own tools carry its id as parentToolUseId. */
export function agentStart(id, description, prompt, { background = false } = {}) {
    return [{ acp: { sessionUpdate: 'tool_call', toolCallId: id, title: description, kind: 'think', status: 'in_progress', rawInput: { description, prompt, subagent_type: 'general-purpose', ...(background ? { run_in_background: true } : {}) }, content: [], _meta: meta('Agent') } }];
}

export function agentEnd(id, summary) {
    return [{ acp: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', content: [text(summary)], _meta: meta('Agent') } }];
}

export function message(value) {
    return [{ acp: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } } }];
}

/**
 * An MCP tool: Claude Code's adapter names it `mcp__<server>__<tool>` in
 * `_meta.claudeCode.toolName`, kind `other`, the answer as text.
 */
export function mcp(id, server, toolName, input, answer, { parent } = {}) {
    return tool(id, { title: `mcp__${server}__${toolName}`, kind: 'other', toolName: `mcp__${server}__${toolName}`, rawInput: input, parent },
        { content: [text(answer)] });
}
