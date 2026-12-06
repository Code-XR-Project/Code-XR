// The live demo Adrián runs by hand in the Code-XR IDE (prompt-agente.txt, 6-dic):
// a shell grep, the Grep tool, reads, a todo list, a new file, a failing test
// run, two background sub-agents while the main agent edits an existing
// function and appends one, new tests, `git mv`, `git rm`, tests again.
//
// Built against a DemoProject: tool answers (grep output, file contents, Grep
// hits) are computed from the real files at replay time, so they are what the
// agent would really have seen.
import * as acp from './acpWire.mjs';

export const PROMPT = 'Live demo: one step at a time. 1. grep -rn "require_text" backend 2. Grep tool for backend.utils.validation ... (prompt-agente.txt)';

const NOTIFICATIONS = `"""Notice texts for a member: due soon, overdue, pending fine."""
from backend.utils.validation import require_text, require_positive


def due_soon_notice(name, title):
    """A loan about to fall due."""
    require_text(name, "name")
    require_text(title, "title")
    return f"{name}, '{title}' is due in two days."


def overdue_notice(name, title, days):
    """A loan past its due date."""
    require_text(name, "name")
    require_positive(days, "days")
    return f"{name}, '{title}' is {days} days late."


def fine_notice(name, amount):
    """A fine still to pay."""
    require_text(name, "name")
    require_positive(amount, "amount")
    return f"{name}, you have a pending fine of {amount} EUR."
`;

const TESTS = `from backend.services.notifications import due_soon_notice, fine_notice, overdue_notice


def test_due_soon():
    assert "due" in due_soon_notice("Ana", "Dune")


def test_overdue():
    assert "late" in overdue_notice("Ana", "Dune", 3)


def test_fine():
    assert "fine" in fine_notice("Ana", 5)
`;

/** Line (1-based) where `needle` starts in `text`. */
function lineOf(text, needle) {
    const index = text.indexOf(needle);
    if (index < 0) { throw new Error(`fixture: "${needle.slice(0, 40)}" not found`); }
    return text.slice(0, index).split('\n').length;
}

/**
 * @param {import('../../lib/project.mjs').DemoProject} project
 * @returns {{ entries: object[], expected: Record<string, string[]> }} the replay entries and
 *   what each search found (root-relative paths)
 */
export function demoPromptSession(project) {
    const abs = (rel) => project.abs(rel);
    const reports = project.read('backend/services/reports.py');
    const validation = project.read('backend/utils/validation.py');
    // 8a: an existing function with several lines gets an empty-input check first.
    const fnHead = 'def report_section_3(rows, options):\n    """Section 3 of the monthly report."""\n';
    const fnHeadNew = `${fnHead}    if not rows:\n        return []\n`;
    const countRows = '\n\ndef count_rows(rows):\n    """How many rows a report has."""\n    return len(rows)\n';
    const reportsTail = reports.trimEnd().split('\n').slice(-2).join('\n');
    const rel = (file) => file.slice(project.root.length + 1).replace(/\\/g, '/');
    const grepOutput = project.grep('require_text', 'backend');
    const validationHits = project.filesContaining('backend.utils.validation');
    // What each search really returned when it ran, for the scenarios to compare with.
    const expected = {
        'bash-grep': [...new Set(grepOutput.split('\n').map((line) => line.split(':')[0]))].sort(),
        'grep-validation': validationHits.map(rel).sort(),
    };
    const entries = [
        ...acp.user(PROMPT),
        // 1. The shell search (#457).
        ...acp.bash('bash-grep', 'grep -rn "require_text" backend', grepOutput),
        // 2. The Grep tool (#323).
        ...acp.grep('grep-validation', 'backend.utils.validation', validationHits),
        // 3. Two reads.
        ...acp.read('read-reports', abs('backend/services/reports.py'), reports),
        ...acp.read('read-validation', abs('backend/utils/validation.py'), validation),
        // 4. A todo list.
        ...acp.plan(['Create notifications.py', 'Run the tests', 'Launch two sub-agents', 'Edit reports.py', 'New tests', 'git mv', 'git rm', 'Run the new tests']),
        // 5. A new file.
        ...acp.write('write-notifications', abs('backend/services/notifications.py'), 'backend/services/notifications.py', NOTIFICATIONS),
        // 6. The test run with a test that fails on purpose.
        ...acp.bash('bash-tests', 'python tools/run_tests.py', 'FAIL: test_fails_on_purpose (tests.test_demo_failure.DemoFailure)\nAssertionError: 2 != 3 : fails on purpose\n\nRan 2 tests in 0.001s\n\nFAILED (failures=1)', { exitCode: 1 }),
        // 7. Two background sub-agents.
        ...acp.agentStart('agent-a', 'Review notifications.py', 'Read backend/services/notifications.py, review it and propose one test per function.', { background: true }),
        ...acp.agentStart('agent-b', 'Summarize the web client', 'Find and read the files under web/ and summarize how it talks to the backend.', { background: true }),
        ...acp.read('a-read', abs('backend/services/notifications.py'), NOTIFICATIONS, { parent: 'agent-a' }),
        ...acp.glob('b-glob', 'web/**/*', [abs('web/src/api.ts'), abs('web/src/board.ts')], { parent: 'agent-b' }),
        // 8. The main agent keeps working while they are out (#544, #412).
        ...acp.edit('edit-reports-fn', abs('backend/services/reports.py'), 'backend/services/reports.py', fnHead, fnHeadNew, lineOf(reports, fnHead)),
        ...acp.read('b-read-api', abs('web/src/api.ts'), project.read('web/src/api.ts'), { parent: 'agent-b' }),
        ...acp.edit('edit-reports-append', abs('backend/services/reports.py'), 'backend/services/reports.py', reportsTail, `${reportsTail}${countRows}`, lineOf(reports, reportsTail) + 2),
        ...acp.grep('a-grep', 'require_text', [abs('backend/utils/validation.py'), abs('backend/services/notifications.py')], { parent: 'agent-a' }),
        ...acp.read('read-validation-again', abs('backend/utils/validation.py'), validation),
        ...acp.read('b-read-board', abs('web/src/board.ts'), project.read('web/src/board.ts'), { parent: 'agent-b' }),
        // 9. They report back.
        ...acp.agentEnd('agent-a', 'Proposed three tests: due soon, overdue, fine.'),
        ...acp.agentEnd('agent-b', 'web/src/api.ts fetches /books over HTTP; board.ts is pure client logic.'),
        // 10-11. New tests and their run.
        ...acp.write('write-tests', abs('tests/test_notifications.py'), 'tests/test_notifications.py', TESTS),
        ...acp.bash('bash-pytest-1', 'python -m pytest tests/test_notifications.py -v', 'tests/test_notifications.py::test_due_soon PASSED\ntests/test_notifications.py::test_overdue PASSED\ntests/test_notifications.py::test_fine PASSED\n\n3 passed in 0.02s'),
        // 12-13. A rename and an edit of the renamed file.
        ...acp.bash('bash-git-mv', 'git mv tools/count-lines.js tools/line-counter.js', '', { disk: { op: 'git', args: ['mv', 'tools/count-lines.js', 'tools/line-counter.js'] } }),
        ...acp.edit('edit-renamed', abs('tools/line-counter.js'), 'tools/line-counter.js', "'use strict';\n", "'use strict';\n// tools/line-counter.js: counts the lines of a file.\n", 1),
        // 14. A delete.
        ...acp.bash('bash-git-rm', 'git rm legacy/isbn.c', "rm 'legacy/isbn.c'", { disk: { op: 'git', args: ['rm', '-q', 'legacy/isbn.c'] } }),
        // 15. Tests again.
        ...acp.bash('bash-pytest-2', 'python -m pytest tests/test_notifications.py -v', '3 passed in 0.02s'),
        ...acp.message('Created notifications.py and its tests, edited reports.py, renamed the line counter and removed legacy/isbn.c. Sub-agent B: the web client fetches /books over HTTP.'),
        ...acp.turnEnd(),
    ];
    return { entries, expected };
}
