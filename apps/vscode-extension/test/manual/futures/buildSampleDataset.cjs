/**
 * The Alternative futures sample (#1006): a small shop project's classic
 * analysis (sample-data.json, the rows the XR analysis writes as data.json)
 * and one futures session over it (sample-session.json) with the three
 * default strategies: Minimal change (+1 complexity in one file), Clean
 * structure (two files edited, one new file) and Defensive and tested (+3
 * complexity, a new test file). Builds the scene datasets the harness and
 * the runtime tests load, through the real builder in out/:
 *
 *   sample-dataset.json          every future ready (A is the suggestion)
 *   sample-dataset-running.json  C still running, B measuring
 *   sample-dataset-none.json     no session: the base city alone
 *
 * Run `npm run compile-tests` first, then `node test/manual/futures/buildSampleDataset.cjs`.
 */
const fs = require('node:fs');
const path = require('node:path');

const here = __dirname;
const { buildFuturesScene } = require(path.join(here, '..', '..', '..', 'out', 'core', 'futures', 'futuresScene.js'));
const { data, baseFiles, ready, running } = require('./sampleSession.cjs');

function write(name, value) {
    fs.writeFileSync(path.join(here, name), `${JSON.stringify(value, null, 1)}\n`);
    console.log(`wrote ${name}`);
}

write('sample-data.json', data);
write('sample-session.json', ready);
write('sample-dataset.json', buildFuturesScene({ rootName: 'shop', baseFiles, session: ready, sessions: [ready], revision: 3 }));
write('sample-dataset-running.json', buildFuturesScene({ rootName: 'shop', baseFiles, session: running, sessions: [running], revision: 2 }));
write('sample-dataset-none.json', buildFuturesScene({ rootName: 'shop', baseFiles, session: null, revision: 1 }));

