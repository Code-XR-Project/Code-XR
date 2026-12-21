// Evidence for one scenario run: named checks (pass / fail), items a person
// must still look at (needs-human), screenshots and notes. Written as
// result.json + report.md under the run folder, one folder per scenario, and
// rolled up per issue by run.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';

export const VERDICT = Object.freeze({ PASS: 'pass', FAIL: 'fail', HUMAN: 'needs-human', SKIP: 'skipped' });

function message(error) {
    if (error && typeof error === 'object' && 'message' in error) {
        return String(error.message);
    }
    return inspect(error);
}

export class Evidence {
    /**
     * @param {{ scenario: { id: string, title: string, issues: number[], layer: string }, dir: string }} options
     */
    constructor({ scenario, dir }) {
        this.scenario = scenario;
        this.dir = dir;
        /** @type {{ name: string, issues: number[], status: string, detail?: string, data?: unknown }[]} */
        this.checks = [];
        /** @type {{ name: string, issues: number[], why: string }[]} */
        this.human = [];
        /** @type {{ name: string, file: string, caption: string, issues: number[] }[]} */
        this.shots = [];
        this.notes = [];
        this.startedAt = Date.now();
        this.error = null;
        fs.mkdirSync(dir, { recursive: true });
    }

    /** Which issues a check proves: the scenario's own by default, or a subset. */
    issuesOf(options) {
        return options?.issues ?? this.scenario.issues;
    }

    /**
     * Runs one assertion. A thrown error marks it failed (the run goes on, so
     * one broken check does not hide the others). Returns the check's value.
     */
    async check(name, fn, options = {}) {
        const issues = this.issuesOf(options);
        try {
            const data = await fn();
            this.checks.push({ name, issues, status: VERDICT.PASS, ...(data !== undefined ? { data } : {}) });
            console.log(`  ✓ ${name}`);
            return data;
        } catch (error) {
            this.checks.push({ name, issues, status: VERDICT.FAIL, detail: message(error) });
            console.log(`  ✗ ${name}\n      ${message(error)}`);
            return undefined;
        }
    }

    /** Something automation cannot judge (a headset, a person's account, taste). Keeps the issue open. */
    needsHuman(name, why, options = {}) {
        this.human.push({ name, issues: this.issuesOf(options), why });
        console.log(`  ? ${name} (needs a person: ${why})`);
    }

    note(text) {
        this.notes.push(text);
    }

    /** Saves a Playwright page (or element) screenshot into the evidence folder. */
    async shot(target, name, caption, options = {}) {
        const file = `${String(this.shots.length + 1).padStart(2, '0')}-${name}.png`;
        await target.screenshot({ path: path.join(this.dir, file) });
        this.shots.push({ name, file, caption, issues: this.issuesOf(options) });
        console.log(`  📷 ${file}`);
        return file;
    }

    /** Registers a PNG some other tool wrote (the IDE's own capture). */
    addShot(srcFile, name, caption, options = {}) {
        const file = `${String(this.shots.length + 1).padStart(2, '0')}-${name}.png`;
        fs.copyFileSync(srcFile, path.join(this.dir, file));
        this.shots.push({ name, file, caption, issues: this.issuesOf(options) });
        return file;
    }

    fail(error) {
        this.error = message(error);
        if (error?.stack) {
            this.notes.push(`Scenario aborted:\n\n\`\`\`\n${error.stack}\n\`\`\``);
        }
    }

    /** The verdict for one issue from this scenario's point of view. */
    verdictFor(issue) {
        const mine = (list) => list.filter((entry) => entry.issues.includes(issue));
        const checks = mine(this.checks);
        if (this.error) { return VERDICT.FAIL; }
        if (checks.some((check) => check.status === VERDICT.FAIL)) { return VERDICT.FAIL; }
        if (mine(this.human).length > 0) { return VERDICT.HUMAN; }
        if (checks.length === 0) { return VERDICT.HUMAN; }
        return VERDICT.PASS;
    }

    toJSON() {
        return {
            scenario: this.scenario,
            startedAt: new Date(this.startedAt).toISOString(),
            durationMs: Date.now() - this.startedAt,
            error: this.error,
            verdicts: Object.fromEntries(this.scenario.issues.map((issue) => [issue, this.verdictFor(issue)])),
            checks: this.checks,
            needsHuman: this.human,
            screenshots: this.shots,
            notes: this.notes,
        };
    }

    write() {
        fs.writeFileSync(path.join(this.dir, 'result.json'), `${JSON.stringify(this.toJSON(), null, 2)}\n`);
        return this.toJSON();
    }
}
