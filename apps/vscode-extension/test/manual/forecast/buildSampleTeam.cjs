'use strict';

/**
 * Regenerates test/manual/forecast/sample-team.json and sample-team.es.json,
 * the Team layer fixture of the forecast harness (#1009): the team history
 * the server would write next to the sample forecast (team-<rev>.json and
 * its Spanish twin), built with the compiled core (buildTeamHistory, the call
 * ForecastService makes).
 *
 *   npm run compile-tests
 *   node test/manual/forecast/buildSampleTeam.cjs [repository-at-the-sample-head]
 *
 * The repository must be checked out at the sample's history.head
 * (`git worktree add --detach /tmp/sample <head>`): the replay walks that
 * history over the trimmed sample city. A shallow clone is fine; the replay
 * simply starts later. test/analysis/forecastTeamRuntime.test.cjs checks the
 * fixture against the sample city.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..', '..', '..');
const { ForecastService } = require(path.join(projectRoot, 'out', 'core', 'forecast', 'forecastService.js'));
const { buildTeamHistory } = require(path.join(projectRoot, 'out', 'core', 'forecast', 'forecastTeam.js'));
const sample = require('./sample-dataset.json');

async function main() {
    const repository = path.resolve(process.argv[2] || path.join(projectRoot, '..', '..'));
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
    if (head !== sample.history.head) {
        throw new Error(`check the repository out at ${sample.history.head} (it is at ${head})`);
    }
    const service = new ForecastService({ root: repository, staticRoot: path.join(repository, '.no-analysis') });
    const build = await service.buildWithHistory();
    for (const locale of ['en', 'es']) {
        const team = buildTeamHistory({ commits: build.commits, dataset: sample, scopePrefix: build.scopePrefix, locale, now: sample.generatedAt });
        if (!team) { throw new Error('no team history for the sample'); }
        team.revision = sample.revision;
        team.generatedAt = sample.generatedAt;
        const target = path.join(__dirname, locale === 'en' ? 'sample-team.json' : 'sample-team.es.json');
        fs.writeFileSync(target, `${JSON.stringify(team)}\n`);
        console.log(`[forecast-team] ${team.events.length} events, ${team.authors.length} authors, ${team.tour.stops.length} stops -> ${target}`);
    }
}

main().catch((error) => { console.error(error); process.exit(1); });
