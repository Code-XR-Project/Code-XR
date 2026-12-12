// @ts-check
/**
 * Experiment mode: what the researcher takes away. `exportBundle` turns the
 * stored sessions into files ready for R, Python or a spreadsheet: the
 * sessions as recorded (JSON), one row per task, one row per block (the unit
 * of a within-subjects comparison), the questionnaire answers in long
 * format, the event log, a codebook that defines every column, and a
 * descriptive summary per condition. Only consented, not withdrawn sessions
 * are exported. Text cells that a spreadsheet would run as a formula are
 * prefixed with an apostrophe.
 */

/** @typedef {import('./session').SessionState} SessionState */
/** @typedef {import('./session').TaskRecord} TaskRecord */
/** @typedef {import('./export').ExportBundle} ExportBundle */

/**
 * @param {unknown} value
 * @returns {string}
 */
export function csvCell(value) {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'boolean') {
        return value ? '1' : '0';
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? String(value) : '';
    }
    let text = typeof value === 'string' ? value : JSON.stringify(value);
    if (/^[=+\-@\t\r]/.test(text)) {
        text = `'${text}`;
    }
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * @param {readonly string[]} header
 * @param {readonly (readonly unknown[])[]} rows
 */
function csv(header, rows) {
    return `${[header.join(','), ...rows.map((row) => row.map(csvCell).join(','))].join('\n')}\n`;
}

/**
 * Sessions that may be exported.
 * @param {readonly SessionState[]} sessions
 */
export function exportableSessions(sessions) {
    return sessions.filter((s) => s.consent?.accepted === true && s.phase !== 'withdrawn' && s.phase !== 'declined');
}

/** @param {SessionState} s */
function sessionColumns(s) {
    return [s.protocol.id, s.protocol.version, s.id, s.participantId, s.group.index + 1, s.host, s.createdAt, s.phase === 'done' && !s.aborted];
}

const SESSION_HEADER = ['study_id', 'protocol_version', 'session_id', 'participant_id', 'group', 'host', 'date', 'completed'];

export const TASK_COLUMNS = Object.freeze([
    ...SESSION_HEADER, 'block', 'condition', 'task_set', 'task_order', 'task_id', 'status', 'correct', 'score', 'duration_ms', 'active_ms', 'paused_ms',
    'confidence', 'answer', 'agent_prompts', 'agent_prompt_chars', 'agent_turns', 'scene_opens', 'scene_visible_ms', 'xr_entries', 'file_opens', 'test_runs', 'violations',
]);

/** @param {readonly SessionState[]} sessions */
export function tasksCsv(sessions) {
    const rows = exportableSessions(sessions).flatMap((s) => s.blocks.flatMap((block, blockIndex) => block.taskIds.flatMap((taskId) => {
        const r = s.tasks[taskId];
        // A task still on screen (a session ended early or in progress) has no outcome yet.
        if (!r || r.status === 'active') {
            return [];
        }
        const c = r.counters;
        return [[
            ...sessionColumns(s), blockIndex + 1, r.conditionId, r.set, r.order, r.taskId, r.status, r.correct, r.score, r.durationMs, r.activeMs, r.pausedMs,
            r.confidence, r.answer, c.agentPrompts, c.agentPromptChars, c.agentTurns, c.sceneOpens, c.sceneVisibleMs, c.xrEntries, c.fileOpens, c.testRuns, c.violations,
        ]];
    })));
    return csv(TASK_COLUMNS, rows);
}

/** @param {readonly number[]} values */
function mean(values) {
    return values.length === 0 ? null : Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 1000) / 1000;
}

/** @param {readonly number[]} values */
function median(values) {
    if (values.length === 0) {
        return null;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? /** @type {number} */ (sorted[middle]) : (/** @type {number} */ (sorted[middle - 1]) + /** @type {number} */ (sorted[middle])) / 2;
}

/** @param {readonly number[]} values */
function sd(values) {
    if (values.length < 2) {
        return null;
    }
    const m = values.reduce((a, b) => a + b, 0) / values.length;
    return Math.round(Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / (values.length - 1)) * 1000) / 1000;
}

export const BLOCK_COLUMNS = Object.freeze([
    ...SESSION_HEADER, 'block', 'condition', 'task_sets', 'tasks', 'tasks_answered', 'tasks_correct', 'accuracy', 'mean_score', 'total_active_ms', 'median_active_ms',
    'agent_prompts', 'scene_visible_ms', 'violations', 'sus', 'tlx_raw',
]);

/**
 * One block's numbers.
 * @param {SessionState} s
 * @param {number} blockIndex
 */
export function blockMeasures(s, blockIndex) {
    const block = /** @type {SessionState['blocks'][number]} */ (s.blocks[blockIndex]);
    const records = block.taskIds.map((id) => s.tasks[id]).filter((r) => r !== undefined && r.status !== 'active');
    const scored = records.filter((r) => r.score !== null);
    // A task cut short by the end of the session is in tasks.csv, but its time says nothing about the condition.
    const finished = records.filter((r) => r.status !== 'aborted');
    const active = finished.map((r) => r.activeMs ?? 0);
    return {
        conditionId: block.conditionId,
        taskSets: block.taskSetIds.join('+'),
        tasks: block.taskIds.length,
        answered: records.filter((r) => r.status === 'answered').length,
        correct: records.filter((r) => r.correct === true).length,
        accuracy: scored.length === 0 ? null : Math.round((scored.filter((r) => r.correct === true).length / scored.length) * 1000) / 1000,
        meanScore: mean(scored.map((r) => /** @type {number} */ (r.score))),
        totalActiveMs: finished.length === 0 ? null : active.reduce((a, b) => a + b, 0),
        medianActiveMs: median(active),
        agentPrompts: records.reduce((a, r) => a + r.counters.agentPrompts, 0),
        sceneVisibleMs: records.reduce((a, r) => a + r.counters.sceneVisibleMs, 0),
        violations: records.reduce((a, r) => a + r.counters.violations, 0),
        sus: block.questionnaires.sus?.score ?? null,
        tlx: block.questionnaires['nasa-tlx']?.score ?? null,
        complete: finished.length === block.taskIds.length,
    };
}

/** @param {readonly SessionState[]} sessions */
export function blocksCsv(sessions) {
    const rows = exportableSessions(sessions).flatMap((s) => s.blocks.map((_, i) => {
        const m = blockMeasures(s, i);
        return [...sessionColumns(s), i + 1, m.conditionId, m.taskSets, m.tasks, m.answered, m.correct, m.accuracy, m.meanScore, m.totalActiveMs, m.medianActiveMs, m.agentPrompts, m.sceneVisibleMs, m.violations, m.sus, m.tlx];
    }));
    return csv(BLOCK_COLUMNS, rows);
}

export const QUESTIONNAIRE_COLUMNS = Object.freeze([...SESSION_HEADER, 'block', 'condition', 'questionnaire', 'item', 'response']);

/** @param {readonly SessionState[]} sessions */
export function questionnairesCsv(sessions) {
    /** @type {unknown[][]} */
    const rows = [];
    for (const s of exportableSessions(sessions)) {
        s.blocks.forEach((block, i) => {
            for (const [id, entry] of Object.entries(block.questionnaires)) {
                for (const [item, response] of Object.entries(entry?.responses ?? {})) {
                    rows.push([...sessionColumns(s), i + 1, block.conditionId, id, item, response]);
                }
                rows.push([...sessionColumns(s), i + 1, block.conditionId, id, 'score', entry?.score ?? null]);
            }
        });
        for (const [id, entry] of Object.entries(s.sessionQuestionnaires)) {
            for (const [item, response] of Object.entries(entry?.responses ?? {})) {
                rows.push([...sessionColumns(s), null, null, id, item, response]);
            }
        }
    }
    return csv(QUESTIONNAIRE_COLUMNS, rows);
}

export const EVENT_COLUMNS = Object.freeze(['session_id', 'participant_id', 't_ms', 'kind', 'block', 'task_id', 'data']);

/** @param {readonly SessionState[]} sessions */
export function eventsCsv(sessions) {
    const rows = exportableSessions(sessions).flatMap((s) => s.events.map((e) => [s.id, s.participantId, e.t, e.kind, e.block === null ? null : e.block + 1, e.task, e.data ? JSON.stringify(e.data) : null]));
    return csv(EVENT_COLUMNS, rows);
}

const CODEBOOK = [
    ['study_id, protocol_version', 'The protocol\'s id and version (the protocol itself is inside sessions.json).'],
    ['session_id', 'Unique id of the session.'],
    ['participant_id', 'Pseudonymous participant code (never a name). The key to identities, if any, is kept outside this tool.'],
    ['group', 'Counterbalancing group (1-based); its order of conditions and task sets is in sessions.json (group.label).'],
    ['host', '"ide" (Code-XR IDE) or "vscode" (VS Code extension).'],
    ['date', 'Date of the session (no time of day is stored).'],
    ['completed', '1 when the session reached the end, 0 when it was ended early by the researcher.'],
    ['block', '1-based block (period) number: the position of the condition in this participant\'s sequence.'],
    ['condition', 'Condition id of the block (for example xr, baseline).'],
    ['task_set, task_sets', 'Task set(s) answered in the block.'],
    ['task_order', '1-based position of the task inside its block.'],
    ['task_id', 'Task id from the protocol (its prompt, answer type and ground truth are in sessions.json).'],
    ['status', 'answered, skipped (the participant gave up), timeout (the time limit ran out) or aborted (the researcher ended the session during the task; unscored).'],
    ['correct', '1 right, 0 wrong (skipped and timed-out tasks with ground truth count as wrong), empty when the task has no ground truth.'],
    ['score', '0-1; partial credit only for list answers (F1 of the given items against the expected ones).'],
    ['duration_ms', 'From the task appearing to its end, pauses included.'],
    ['active_ms', 'duration_ms without the time the session was paused: the completion time to analyse.'],
    ['paused_ms', 'Time the session was paused during the task.'],
    ['confidence', 'Self-rated confidence in the answer, 1 (not at all) to 5 (completely); empty if not asked.'],
    ['answer', 'The answer as entered.'],
    ['agent_prompts, agent_prompt_chars', 'Prompts sent to an AI agent during the task and their total length in characters. Their text is never recorded. In the IDE they come from its chats; in VS Code from the local transcripts of Claude Code and Codex, which cut a prompt at 160 characters.'],
    ['agent_turns', 'Agent turns that ended during the task.'],
    ['scene_opens', 'Code-XR analyses (XR scenes) opened during the task.'],
    ['scene_visible_ms', 'Time a Code-XR scene was visible on screen during the task.'],
    ['xr_entries', 'Immersive (headset) sessions entered during the task.'],
    ['file_opens', 'Files opened in the editor during the task.'],
    ['test_runs', 'Test runs started during the task.'],
    ['violations', 'Uses of a feature the block\'s condition turns off (for example opening a scene in the baseline condition). Non-zero values deserve a look before analysis.'],
    ['tasks, tasks_answered, tasks_correct', 'Per block: tasks planned, answered, and right.'],
    ['accuracy', 'Per block: right / tasks with ground truth.'],
    ['mean_score', 'Per block: mean of score over tasks with ground truth.'],
    ['total_active_ms, median_active_ms', 'Per block: sum and median of active_ms.'],
    ['sus', 'System Usability Scale, 0-100 (Brooke 1996): 2.5 x (sum of odd items - 5 + 25 - sum of even items).'],
    ['tlx_raw', 'Raw NASA-TLX workload, 0-100: mean of the six subscales (Hart & Staveland 1988; Hart 2006). Performance runs from 0 perfect to 100 failure.'],
    ['questionnaire, item, response', 'questionnaires.csv, long format: one row per item; the row with item "score" holds the questionnaire\'s score.'],
    ['t_ms', 'events.csv: milliseconds since consent was given.'],
    ['kind, data', 'events.csv: event type (task.shown, task.answered, agent.prompt, scene.opened, ...) and its allowed fields as JSON.'],
];

export function codebookMarkdown() {
    return [
        '# Codebook',
        '',
        'Columns of the Code-XR experiment mode export. All times are milliseconds.',
        '',
        '| Column | Meaning |',
        '|---|---|',
        ...CODEBOOK.map(([column, meaning]) => `| ${column} | ${meaning} |`),
        '',
    ].join('\n');
}

/**
 * @param {string} label
 * @param {readonly number[]} values
 */
function statRow(label, values) {
    const fmt = (/** @type {number | null} */ v) => (v === null ? '-' : String(v));
    return `| ${label} | ${values.length} | ${fmt(mean(values))} | ${fmt(median(values))} | ${fmt(sd(values))} |`;
}

/**
 * A descriptive summary per condition (block level), for a first look; the
 * inferential analysis belongs in R or Python over blocks.csv.
 * @param {readonly SessionState[]} sessions
 */
export function summaryMarkdown(sessions) {
    const included = exportableSessions(sessions);
    const protocol = included[0]?.protocol;
    const lines = ['# Summary', '', `Sessions exported: ${included.length} (${included.filter((s) => s.phase === 'done' && !s.aborted).length} complete).`, ''];
    if (!protocol) {
        return `${lines.join('\n')}No sessions yet.\n`;
    }
    const studies = new Set(included.map((s) => `${s.protocol.id}@${s.protocol.version}`));
    if (studies.size > 1) {
        lines.push(`Warning: the export mixes ${studies.size} protocols or versions (${[...studies].join(', ')}). Analyse them separately.`, '');
    }
    for (const condition of protocol.conditions) {
        const blocks = included.flatMap((s) => s.blocks.map((_, i) => blockMeasures(s, i)).filter((m) => m.conditionId === condition.id && m.complete));
        lines.push(`## ${condition.title} (\`${condition.id}\`)`, '', '| Measure (per block) | n | Mean | Median | SD |', '|---|---|---|---|---|');
        lines.push(statRow('Accuracy (0-1)', blocks.flatMap((m) => (m.accuracy === null ? [] : [m.accuracy]))));
        lines.push(statRow('Total active time (s)', blocks.flatMap((m) => (m.totalActiveMs === null ? [] : [Math.round(m.totalActiveMs / 100) / 10]))));
        lines.push(statRow('Agent prompts', blocks.map((m) => m.agentPrompts)));
        lines.push(statRow('SUS (0-100)', blocks.flatMap((m) => (m.sus === null ? [] : [m.sus]))));
        lines.push(statRow('Raw TLX (0-100)', blocks.flatMap((m) => (m.tlx === null ? [] : [m.tlx]))));
        lines.push('');
    }
    const violations = included.reduce((a, s) => a + Object.values(s.tasks).reduce((b, r) => b + r.counters.violations, 0), 0);
    if (violations > 0) {
        lines.push(`Condition violations recorded: ${violations} (see the violations column before analysing).`, '');
    }
    lines.push('Descriptive only. Test hypotheses on blocks.csv with a model that includes period (block), sequence (group) and participant, as the study protocol describes.', '');
    return lines.join('\n');
}

/**
 * Every export file, by name.
 * @param {readonly SessionState[]} sessions
 * @returns {ExportBundle}
 */
export function exportBundle(sessions) {
    const included = exportableSessions(sessions);
    return {
        'sessions.json': `${JSON.stringify({ format: 'codexr-experiment-export', formatVersion: 1, sessions: included }, null, 2)}\n`,
        'tasks.csv': tasksCsv(included),
        'blocks.csv': blocksCsv(included),
        'questionnaires.csv': questionnairesCsv(included),
        'events.csv': eventsCsv(included),
        'codebook.md': codebookMarkdown(),
        'summary.md': summaryMarkdown(included),
    };
}
